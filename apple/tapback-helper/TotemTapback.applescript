-- Totem Tapback: the one thing on the Mac allowed to press Messages' Tapback
-- buttons for Totem. It is its own app so that macOS's Accessibility grant
-- belongs to it alone, not to the node process every agent Totem runs shares.
--
-- It does two jobs: react to a message with one of the six classic tapbacks, and
-- mark a conversation read (which sends the read receipt). Totem checks chat.db
-- before and after, so a reaction that landed on the wrong message is reported.
-- Two ways to reach the message:
--
-- reactTo: by its GUID. Messages opens that message by itself, in the view it
-- uses for replies, and the first bubble there is the message (as
-- beeper/platform-imessage does, MIT). Never ⌘T: if that view does not open,
-- nothing is pressed. A message that is itself a reply opens under the message
-- it answers, so Totem does not ask for one.
--
-- react: a reply, while it is the conversation's newest message, by ⌘T, which
-- acts on that one only and does nothing while it is scrolled out of sight. The
-- steps follow openclaw/imsg's ReactCommand (MIT, Peter Steinberger), fixed for
-- macOS 27: Search focused first, the chat opened by its identifier, the
-- composer focused, ⌘T, then the picker button found by its AX identifier.
--
-- markRead: opens the conversation in front, which marks it read, and presses
-- Mark as Read in the menu bar if it is still unread. Never a toggle.
--
-- Messages marks whatever conversation it shows as read the moment it comes to
-- the front, so every way in first has it show the right one from behind.
--
-- Built and installed by apple/tapback-helper/install.ts as a stay-open applet.

-- ChatKit's own accessibility names (Accessibility.loctable, English). In another
-- language reactTo finds neither and stops.
property replyViewName : "Reply transcript"
property tapbackActionNames : {"Name:Tapback", "Name:Tapback Details…"}
property markReadName : "Mark as Read"

on requireFocus(attributeName, expectedValue)
	tell application "System Events" to tell process "Messages"
		repeat 50 times
			set focusedItem to value of attribute "AXFocusedUIElement"
			if exists attribute attributeName of focusedItem then
				if value of attribute attributeName of focusedItem is expectedValue then return
			end if
			delay 0.1
		end repeat
	end tell
	error "Messages did not focus " & expectedValue
end requireFocus

on focusSearch()
	tell application "System Events" to tell process "Messages"
		repeat 50 times
			if not frontmost then error "Messages lost focus before navigation"
			keystroke "f" using command down
			delay 0.1
			set focusedItem to value of attribute "AXFocusedUIElement"
			if subrole of focusedItem is "AXSearchField" then return
		end repeat
	end tell
	error "Messages did not focus Search"
end focusSearch

-- A group of the window by its AXIdentifier, and by its name unless that is "".
-- The big lists are never walked. The window can change under the walk (its parts
-- are found by position), so a walk that trips is started again.
on findGroup(mainWindow, wantedID, wantedName)
	repeat with attempt from 1 to 5
		try
			return my walkFor(mainWindow, wantedID, wantedName)
		on error message number n
			if attempt is 5 then error message number n
			delay 0.2
		end try
	end repeat
end findGroup

on walkFor(parentElement, wantedID, wantedName)
	set inside to {}
	tell application "System Events"
		set kids to get groups of parentElement
		if kids is {} then return missing value
		-- One question for all of them, since asking each in turn takes seconds. It
		-- fails where one of them has no such attribute, as the window's own do.
		try
			set kidIDs to value of attribute "AXIdentifier" of groups of parentElement
		on error
			set kidIDs to {}
			repeat with kid in kids
				if exists attribute "AXIdentifier" of kid then
					set end of kidIDs to value of attribute "AXIdentifier" of kid
				else
					set end of kidIDs to ""
				end if
			end repeat
		end try
		repeat with i from (count of kids) to 1 by -1
			set kid to item i of kids
			set kidID to item i of kidIDs
			if kidID is wantedID then
				if wantedName is "" then return kid
				if value of attribute "AXDescription" of kid is wantedName then return kid
			else if kidID is not in {"TranscriptCollectionView", "ConversationList", "CKConversationListCollectionView", "MessageEntryView", "TapbackPickerCollectionView", "Toolbar"} then
				set end of inside to kid
			end if
		end repeat
	end tell
	repeat with kid in inside
		set found to my walkFor(contents of kid, wantedID, wantedName)
		if found is not missing value then return found
	end repeat
	return missing value
end walkFor

-- chatURL: sms://open?groupid=<chat_identifier, percent-encoded>;
-- buttonID: heart | thumbsUp | thumbsDown | ha | exclamation | questionMark
on react(chatURL, buttonID)
	my requireButton(buttonID)
	my requireChatURL(chatURL)
	return my keepingFront("newest", "", chatURL, buttonID)
end react

-- messageRef: message.guid.
on reactTo(messageRef, chatURL, buttonID)
	my requireButton(buttonID)
	my requireMessageRef(messageRef)
	my requireChatURL(chatURL)
	return my keepingFront("message", messageRef, chatURL, buttonID)
end reactTo

on markRead(chatURL)
	my requireChatURL(chatURL)
	return my keepingFront("read", "", chatURL, "")
end markRead

-- Every step of reactTo but the last: opens the message and its Tapback picker,
-- closes both and says what it saw (control names only, never a message's words).
on rehearse(messageRef, chatURL)
	my requireMessageRef(messageRef)
	my requireChatURL(chatURL)
	return my keepingFront("rehearse", messageRef, chatURL, "")
end rehearse

on requireButton(buttonID)
	if buttonID is not in {"heart", "thumbsUp", "thumbsDown", "ha", "exclamation", "questionMark"} then error "Unknown tapback " & buttonID
end requireButton

-- It goes into a URL handed to a shell: letters, digits and hyphens only.
on requireMessageRef(messageRef)
	if length of messageRef < 8 or length of messageRef > 80 then error "Not a message id"
	repeat with c in characters of messageRef
		if "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-" does not contain (contents of c) then error "Not a message id"
	end repeat
end requireMessageRef

on requireChatURL(chatURL)
	if chatURL does not start with "sms://open?groupid=" then error "Not a conversation"
end requireChatURL

-- Put the Mac back as it was afterwards: whatever was in front returns, and
-- Messages goes back behind (hidden) unless it was the app in front.
on keepingFront(way, messageRef, chatURL, buttonID)
	set previousApp to ""
	set messagesWasVisible to false
	set answer to "ok"
	try
		tell application "System Events"
			set previousApp to bundle identifier of first application process whose frontmost is true
			if exists process "Messages" then set messagesWasVisible to visible of process "Messages"
		end tell
	end try
	try
		my showBehind(chatURL)
		if way is "newest" then
			my pressTapback(chatURL, buttonID)
		else if way is "message" then
			my pressTapbackOn(messageRef, buttonID)
		else if way is "read" then
			set answer to my pressMarkRead(chatURL)
		else
			set answer to my walkThrough(messageRef)
		end if
	on error message number n
		my restoreFront(previousApp, messagesWasVisible)
		error message number n
	end try
	my restoreFront(previousApp, messagesWasVisible)
	return answer
end keepingFront

-- Messages is hidden again only if it was hidden (or not open) before.
on restoreFront(previousApp, messagesWasVisible)
	delay 0.4
	try
		if previousApp is not "com.apple.MobileSMS" then
			if not messagesWasVisible then tell application "System Events" to set visible of process "Messages" to false
			-- By bundle id: a process's name is not always its app's name.
			if previousApp is not "" and previousApp is not missing value then tell application id previousApp to activate
		end if
	end try
end restoreFront

-- Has Messages show the conversation without coming to the front. Coming to the
-- front too early would mark the one it showed before as read, so this waits for
-- the window to change: at most 1.5 s, since it may show the right one already,
-- and longer while Messages is still starting and has no window.
on showBehind(chatURL)
	set shownBefore to my shownTitle()
	do shell script "/usr/bin/open -g -b com.apple.MobileSMS " & quoted form of chatURL
	repeat with tenths from 1 to 100
		delay 0.1
		set shownNow to my shownTitle()
		if shownNow is not "" and (shownNow is not shownBefore or tenths > 14) then exit repeat
	end repeat
	-- Starting up, it may show the last conversation before going to this one.
	if shownBefore is "" then delay 2
	delay 0.4
end showBehind

on shownTitle()
	try
		tell application "System Events" to return name of window 1 of process "Messages" as text
	end try
	return ""
end shownTitle

on bringMessagesFront()
	do shell script "/usr/bin/open -b com.apple.MobileSMS"
	tell application "System Events" to tell process "Messages"
		repeat 50 times
			if frontmost then return
			delay 0.1
		end repeat
	end tell
	error "Messages is not in front"
end bringMessagesFront

on messagesWindow()
	tell application "System Events" to tell process "Messages"
		-- A moment after coming to the front, none has the focus yet.
		repeat 30 times
			if exists attribute "AXFocusedWindow" then
				set mainWindow to value of attribute "AXFocusedWindow"
				if mainWindow is not missing value then
					if subrole of mainWindow is not "AXStandardWindow" then error "Messages has a dialog open"
					return mainWindow
				end if
			end if
			delay 0.1
		end repeat
	end tell
	error "Messages has no window open"
end messagesWindow

on openPicker(mainWindow)
	repeat 6 times
		delay 0.2
		set picker to my findGroup(mainWindow, "TapbackPickerCollectionView", "")
		if picker is not missing value then return picker
	end repeat
	error "Messages did not open the Tapback picker"
end openPicker

on clickReaction(picker, buttonID)
	tell application "System Events" to tell process "Messages"
		set reactionButton to first button of picker whose value of attribute "AXIdentifier" is buttonID
		if not frontmost then error "Messages lost focus before choosing Tapback"
		if not enabled of reactionButton then error "That tapback is not available on this message"
		click reactionButton
	end tell
end clickReaction

-- The conversation open in front with its message box focused, and its window.
on openChat(chatURL)
	my bringMessagesFront()
	-- ⌘T in an open reply view would act on that message instead.
	my closeReplyView(my messagesWindow())
	my focusSearch()
	do shell script "/usr/bin/open -b com.apple.MobileSMS " & quoted form of chatURL
	my requireFocus("AXIdentifier", "messageBodyField")
	return my messagesWindow()
end openChat

on pressTapback(chatURL, buttonID)
	my clickReaction(my newestPicker(chatURL), buttonID)
end pressTapback

on newestPicker(chatURL)
	set mainWindow to my openChat(chatURL)
	tell application "System Events" to tell process "Messages"
		if not frontmost then error "Messages lost focus before opening Tapback"
		-- End: opening an old message leaves the conversation scrolled up to it.
		key code 119
		delay 0.7
		if not frontmost then error "Messages lost focus before opening Tapback"
		keystroke "t" using command down
	end tell
	return my openPicker(mainWindow)
end newestPicker

-- The menu bar's Mark as Read, or missing value: once the conversation is read
-- the same item says Mark as Unread, so it is only ever found by this name.
on markReadItem()
	tell application "System Events" to tell process "Messages"
		repeat with barItem in (get menu bar items of menu bar 1)
			if exists menu 1 of barItem then
				if exists menu item markReadName of menu 1 of barItem then
					set found to menu item markReadName of menu 1 of barItem
					if enabled of found then return found
				end if
			end if
		end repeat
	end tell
	return missing value
end markReadItem

on pressMarkRead(chatURL)
	my openChat(chatURL)
	-- Being in front usually does it by itself.
	delay 1.5
	set found to my markReadItem()
	if found is missing value then return "ok opened"
	tell application "System Events"
		if not (frontmost of process "Messages") then error "Messages lost focus before marking the conversation read"
		click found
	end tell
	delay 0.5
	return "ok pressed"
end pressMarkRead

-- The open reply view, or missing value. The chat's own transcript can still be
-- there behind it, under another name.
on findReplyView(mainWindow)
	return my findGroup(mainWindow, "TranscriptCollectionView", replyViewName)
end findReplyView

-- The bubble's own Tapback action: "Tapback", or "Tapback Details…" on some (both
-- open the picker). Messages adds its actions as "Name:<title>", then a target
-- and a selector on lines of their own. "" is a bubble that offers others but not
-- that, and missing value is no bubble.
on tapbackActionOf(bubble)
	set answer to missing value
	tell application "System Events"
		repeat with actionName in (get name of actions of bubble)
			set actionName to contents of actionName
			if actionName is not missing value and actionName starts with "Name:" then
				if tapbackActionNames contains (paragraph 1 of actionName as text) then return actionName
				set answer to ""
			end if
		end repeat
	end tell
	return answer
end tapbackActionOf

-- The first bubble (dates and names above it are none). The ones below it are its
-- replies, so one that takes no tapback is never passed over for the next.
on firstBubble(replyView)
	tell application "System Events"
		set seen to 0
		repeat with cell in (get UI elements of replyView)
			set seen to seen + 1
			if seen > 15 then exit repeat
			if (count of UI elements of cell) > 0 then
				set bubble to UI element 1 of cell
				set actionName to my tapbackActionOf(bubble)
				if actionName is "" then return missing value
				if actionName is not missing value then return bubble
			end if
		end repeat
	end tell
	return missing value
end firstBubble

on closeReplyView(mainWindow)
	set replyView to my findReplyView(mainWindow)
	if replyView is missing value then return
	tell application "System Events" to perform action "AXCancel" of replyView
	repeat 15 times
		delay 0.1
		if my findReplyView(mainWindow) is missing value then
			delay 0.4
			return
		end if
	end repeat
	error "Messages would not close the reply it had open"
end closeReplyView

-- Any reply view already open is closed first, so the one found is this message's.
on openMessage(messageRef)
	my bringMessagesFront()
	set mainWindow to my messagesWindow()
	my closeReplyView(mainWindow)
	do shell script "/usr/bin/open " & quoted form of ("imessage:open?message-guid=" & messageRef & "&overlay=1")
	repeat 25 times
		delay 0.2
		set replyView to my findReplyView(mainWindow)
		if replyView is not missing value then
			-- Let it settle: the cells are laid out as it slides in.
			delay 0.5
			set bubble to my firstBubble(replyView)
			if bubble is not missing value then return {mainWindow, bubble}
		end if
	end repeat
	error "Messages did not open that message by itself" & my whatIsThere(mainWindow)
end openMessage

on pressTapbackOn(messageRef, buttonID)
	set {mainWindow, bubble} to my openMessage(messageRef)
	my askForPicker(bubble)
	my clickReaction(my openPicker(mainWindow), buttonID)
	-- The reply view stays open: closing it at once can take the reaction back.
	-- The next reaction closes it.
	delay 0.6
end pressTapbackOn

on askForPicker(bubble)
	set actionName to my tapbackActionOf(bubble)
	tell application "System Events" to tell process "Messages"
		if not frontmost then error "Messages lost focus before opening Tapback"
		perform action actionName of bubble
	end tell
end askForPicker

on walkThrough(messageRef)
	set {mainWindow, bubble} to my openMessage(messageRef)
	my askForPicker(bubble)
	set picker to my openPicker(mainWindow)
	set seen to {}
	tell application "System Events"
		repeat with b in (get buttons of picker)
			if exists attribute "AXIdentifier" of b then set end of seen to value of attribute "AXIdentifier" of b
		end repeat
		tell process "Messages"
			if frontmost then key code 53
		end tell
	end tell
	delay 0.5
	my closeReplyView(mainWindow)
	set AppleScript's text item delimiters to " "
	set answer to "ok " & (seen as text)
	set AppleScript's text item delimiters to ""
	return answer
end walkThrough

-- For the error when the message cannot be reached: whether the reply view opened,
-- and what its first bubbles offer.
on whatIsThere(mainWindow)
	set notes to {}
	try
		set replyView to my findReplyView(mainWindow)
		if replyView is missing value then
			set end of notes to "no reply view"
		else
			tell application "System Events"
				set seen to 0
				repeat with cell in (get UI elements of replyView)
					set seen to seen + 1
					if seen > 4 then exit repeat
					set kids to count of UI elements of cell
					set offers to ""
					if kids > 0 then
						repeat with actionName in (get name of actions of UI element 1 of cell)
							if contents of actionName is not missing value then set offers to offers & "/" & paragraph 1 of (contents of actionName)
						end repeat
					end if
					set end of notes to (role of cell) & " " & kids & offers
				end repeat
			end tell
		end if
	end try
	set AppleScript's text item delimiters to "; "
	set answer to " (" & (notes as text) & ")"
	set AppleScript's text item delimiters to ""
	return answer
end whatIsThere

-- Bumped whenever this script changes; Totem asks for a matching helper.
-- (Not `version`, which AppleScript already means as the app's own version.)
on helperVersion()
	return "7"
end helperVersion

-- Asked by Totem's "Set up reactions". Reading another app's menu bar needs the
-- Accessibility grant, so macOS offers to add this app to its list. It reads
-- nothing Totem keeps, and an app already allowed sees no dialog.
on askForAccess()
	try
		tell application "System Events" to tell process "Finder" to get name of menu bar 1
	end try
	return "ok"
end askForAccess

-- Totem asks this before offering reactions: it answers only when it is
-- installed, running and allowed to script the Messages window.
-- `UI elements enabled` says yes on macOS 27 with the switch off, so this reads
-- something the switch guards. A read of an attribute never brings up a dialog.
on ready()
	try
		tell application "System Events" to get value of attribute "AXMenuBar" of process "Finder"
		return true
	on error message number n
		-- Refused by the Automation list, not by the switch: Totem says so.
		if n is -1743 then error message number n
		return false
	end try
end ready

on idle
	return 600
end idle
