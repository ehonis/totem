-- Totem Tapback: the one thing on the Mac allowed to press Messages' Tapback
-- buttons for Totem. It is its own app so that macOS's Accessibility grant
-- belongs to it alone, not to the node process every agent Totem runs shares.
--
-- It does one job: open a conversation and react to its newest message with
-- one of the six classic tapbacks. That is Messages' own limit with System
-- Integrity Protection on (⌘T acts on the newest message). Totem checks chat.db
-- before and after, so a reaction that landed on the wrong message is reported.
--
-- The UI steps follow openclaw/imsg's ReactCommand (MIT, Peter Steinberger),
-- fixed for macOS 27: Search focused first, the chat opened by its identifier,
-- the composer focused, ⌘T, then the picker button found by its AX identifier.
--
-- Built and installed by apple/tapback-helper/install.ts as a stay-open applet.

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

on findTapbackPicker(parentElement)
	tell application "System Events"
		if exists attribute "AXIdentifier" of parentElement then
			set elementID to value of attribute "AXIdentifier" of parentElement
			if elementID is "TapbackPickerCollectionView" then return parentElement
			if elementID is in {"TranscriptCollectionView", "CKConversationListCollectionView", "MessageEntryView"} then return missing value
		end if
		set childGroups to reverse of (groups of parentElement)
		repeat with childRef in childGroups
			set found to my findTapbackPicker(contents of childRef)
			if found is not missing value then return found
		end repeat
	end tell
	return missing value
end findTapbackPicker

-- chatGUID: chat.guid ("iMessage;-;+15551234567"); chatURL: sms://open?groupid=<chat_identifier, percent-encoded>;
-- buttonID: heart | thumbsUp | thumbsDown | ha | exclamation | questionMark
on react(chatGUID, chatURL, buttonID)
	if buttonID is not in {"heart", "thumbsUp", "thumbsDown", "ha", "exclamation", "questionMark"} then error "Unknown tapback " & buttonID
	-- Put the Mac back as it was afterwards: whatever was in front returns, and
	-- Messages goes back behind (hidden) unless it was the app in front.
	set previousApp to ""
	set messagesWasVisible to false
	try
		tell application "System Events"
			set previousApp to bundle identifier of first application process whose frontmost is true
			if exists process "Messages" then set messagesWasVisible to visible of process "Messages"
		end tell
	end try
	try
		my pressTapback(chatGUID, chatURL, buttonID)
	on error message number n
		my restoreFront(previousApp, messagesWasVisible)
		error message number n
	end try
	my restoreFront(previousApp, messagesWasVisible)
	return "ok"
end react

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

on pressTapback(chatGUID, chatURL, buttonID)
	tell application "Messages"
		activate
		set targetChat to chat id chatGUID
	end tell
	tell application "System Events" to tell process "Messages"
		repeat 50 times
			if frontmost then exit repeat
			delay 0.1
		end repeat
		if not frontmost then error "Messages is not in front"
	end tell
	my focusSearch()
	tell application "Messages" to open location chatURL
	my requireFocus("AXIdentifier", "messageBodyField")
	tell application "System Events"
		tell process "Messages"
			if not frontmost then error "Messages lost focus before opening Tapback"
			set mainWindow to value of attribute "AXFocusedWindow"
			if subrole of mainWindow is not "AXStandardWindow" then error "Messages has a dialog open"
			keystroke "t" using command down
			set picker to missing value
			repeat 3 times
				delay 0.2
				set picker to my findTapbackPicker(mainWindow)
				if picker is not missing value then exit repeat
			end repeat
			if picker is missing value then error "Messages did not open the Tapback picker"
			set reactionButton to first button of picker whose value of attribute "AXIdentifier" is buttonID
			if not frontmost then error "Messages lost focus before choosing Tapback"
			if not enabled of reactionButton then error "That tapback is not available on this message"
			click reactionButton
		end tell
	end tell
end pressTapback

-- Bumped whenever this script changes; Totem asks for a matching helper.
-- (Not `version`, which AppleScript already means as the app's own version.)
on helperVersion()
	return "3"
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
on ready()
	tell application "System Events" to return UI elements enabled
end ready

on idle
	return 600
end idle
