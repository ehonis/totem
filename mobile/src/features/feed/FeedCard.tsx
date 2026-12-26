// One card of the deck (web/src/feed/FeedCard.tsx): its face, which fills the slot, and
// its actions under it. A deck card's face is its kind's flat colour; a story's is the
// page's own surface. Double-tap likes, except on a fact, where a tap turns it over
// (FactBody's own); long-press anywhere, or ⋯, opens the chips (a native menu), which also hold Save to
// memory, Save as task and Chat about this. A thumbs-down only records: the card stays,
// as every card does until tomorrow.
import React, { memo, useRef } from 'react'
import { Linking, Pressable, View } from 'react-native'
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated'
import IconArrowDown from '@tabler/icons-react-native/dist/esm/icons/IconArrowDown.mjs'
import IconHeart from '@tabler/icons-react-native/dist/esm/icons/IconHeart.mjs'
import IconHeartFilled from '@tabler/icons-react-native/dist/esm/icons/IconHeartFilled.mjs'
import IconThumbDown from '@tabler/icons-react-native/dist/esm/icons/IconThumbDown.mjs'
import IconThumbDownFilled from '@tabler/icons-react-native/dist/esm/icons/IconThumbDownFilled.mjs'
import IconDots from '@tabler/icons-react-native/dist/esm/icons/IconDots.mjs'
import IconExternalLink from '@tabler/icons-react-native/dist/esm/icons/IconExternalLink.mjs'
import IconSparkles from '@tabler/icons-react-native/dist/esm/icons/IconSparkles.mjs'
import IconMessageCircle from '@tabler/icons-react-native/dist/esm/icons/IconMessageCircle.mjs'
import { ApiError, AuthError } from '../../lib/api'
import { feedCardContext } from '../../lib/chat/about/context'
import { answered, isDeckType, isFact, isGame, learnedLabel, lookOf } from '../../lib/feed/deck'
import { saveCardAsTask, saveCardToMemory } from '../../lib/feed/extras/api'
import { drawnType, extraErrorText, saveItems } from '../../lib/feed/extras/model'
import { CHIP_OPTIONS, cardKind, openLabel, readTag, timeAgo } from '../../lib/feed/model'
import { isTasteType } from '../../lib/feed/taste/model'
import type { FeedCard as Card, CardExtras as Extras, SignalKind } from '../../lib/feed/types'
import { pushError, pushSuccess } from '../../lib/toast'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { impact } from '../../ui/haptics'
import { showMenu } from '../../ui/menu'
import { chatAbout } from '../../ui/chatAbout'
import { bodyFor, type BodyProps } from './cards'
import AlsoOn from './cards/AlsoOn'
import { CardScroll, CardTouch, FACE_RADIUS, INK } from './cards/deckParts'
import CardExtras from './extras/CardExtras'
import { KIND_ICONS } from './kindIcons'
import { feedStyles as fs } from './styles'

const DOUBLE_TAP_MS = 320

interface Props extends Omit<BodyProps, 'head' | 'onMenu'> {
  now: number
  /** "Card 3 of 12, Quiz, not played": what VoiceOver says of the card. */
  label: string
  onSignal: (card: Card, kind: SignalKind) => void
  /** The card's extras changed (explained, collapsed, saved): the screen keeps them on the card. */
  onExtras: (card: Card, extras: Extras) => void
  onNext: () => void
}

function FeedCardView({ card, now, label, onSignal, onExtras, onNext, ...body }: Props) {
  const lastTap = useRef(0)
  const heart = useSharedValue(0)
  const Body = bodyFor(card.type)
  // A wildcard is labelled in its body and otherwise drawn as the card it wraps.
  const kind = cardKind(drawnType(card))
  const deck = isDeckType(card.type)
  const fact = isFact(card.type)
  const played = answered(card)
  const look = lookOf(card.type)
  // A deck card carries its own source line; a question not answered yet has nothing to save.
  const open = deck ? null : openLabel(card)
  const saves = card.type !== 'you' && (!isGame(card.type) || played) ? saveItems(card) : []
  // A taste card has its own actions: no like, chips, double-tap or long press.
  const taste = isTasteType(card.type)
  const burst = useAnimatedStyle(() => ({ opacity: heart.value, transform: [{ scale: 0.5 + heart.value * 0.7 }] }))

  const like = () => {
    impact()
    heart.value = withSequence(withTiming(1, { duration: 160 }), withTiming(0, { duration: 520 }))
    if (!card.liked) onSignal(card, 'like')
  }
  const onTap = () => {
    const t = Date.now()
    if (t - lastTap.current < DOUBLE_TAP_MS) { lastTap.current = 0; like() } else lastTap.current = t
  }
  const chatAboutCard = () => chatAbout(() => feedCardContext(card))
  // Saving happens only here, on his tap: nothing saves a card on its own.
  const save = async (what: 'memory' | 'task') => {
    try {
      const x = what === 'memory' ? await saveCardToMemory(card.id) : await saveCardAsTask(card.id)
      onExtras(card, x)
      pushSuccess(what === 'memory' ? 'Saved to memory' : 'Saved as a task')
    } catch (e: any) {
      if (!(e instanceof AuthError)) pushError(extraErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e)))
    }
  }
  const chips = () => {
    if (taste) return
    showMenu(
      [
        ...CHIP_OPTIONS.map((c) => ({
          label: card.chips.includes(c.kind) ? `${c.label} ✓` : c.label,
          onPress: () => { if (!card.chips.includes(c.kind)) onSignal(card, c.kind) },
        })),
        ...saves.map((s) => ({
          label: s.done ? `${s.label} ✓` : s.label,
          onPress: () => { if (!s.done) void save(s.kind) },
        })),
        { label: 'Chat about this', onPress: chatAboutCard },
      ],
      { title: 'Tell the Feed' },
    )
  }

  const touches = taste ? null : { onPress: onTap, onLongPress: chips }

  const Icon = KIND_ICONS[kind]
  const learned = deck ? learnedLabel(card.data.learnedOn, body.dayKey) : null
  const head = (color = INK) => (
    <View accessible accessibilityRole="header" accessibilityLabel={learned ? `${label}. ${learned}` : label} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 }}>
      <Icon size={18} color={color} strokeWidth={2} />
      <T size={15} weight={600} color={color}>{look.label}</T>
      {learned ? <T size={15} color={color}>{learned}</T> : null}
    </View>
  )
  const who = card.author || card.data.channel || card.source?.label || 'Post'
  const meta = (
    <View style={fs.meta} accessible accessibilityRole="header" accessibilityLabel={`${label}, ${kind === 'read' ? card.data.site || card.source?.label || '' : who}`}>
      {taste ? (
        <><Icon size={16} color={colors.muted} strokeWidth={1.75} /><T style={fs.src}>Taste training</T><T style={fs.metaText}>· {card.type === 'design' ? 'Design' : 'Writing'}</T></>
      ) : kind === 'trending' || kind === 'digest' ? (
        <><Icon size={16} color={colors.muted} /><T style={fs.src}>{card.data.label || card.source?.label || 'News'}</T></>
      ) : kind === 'read' ? (
        <><T style={fs.tag}>{readTag(card.data)}</T><T style={fs.metaText}>{card.data.site || card.source?.label}</T>{card.data.points ? <T style={fs.metaText}>· {card.data.points} points</T> : null}</>
      ) : (
        <>
          <View style={fs.av}><T size={13} weight={700} color={colors.bg} maxFontSizeMultiplier={1.3}>{who.slice(0, 1).toUpperCase()}</T></View>
          <T style={fs.src}>{who}</T>
          {card.data.platform ? <T style={fs.metaText}>· {card.data.platform}</T> : null}
          {card.publishedAt ? <T style={fs.metaText}>· {timeAgo(card.publishedAt, now)}</T> : null}
        </>
      )}
    </View>
  )
  const drawn = <Body {...body} card={card} head={head} onMenu={chips} />
  const openLink = () => { if (card.url) { body.onOpened(card); void Linking.openURL(card.url) } }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, borderRadius: FACE_RADIUS, overflow: 'hidden', backgroundColor: fact ? undefined : deck ? look.color : colors.bg2 }}>
        <CardTouch value={touches}>
          {deck ? drawn : (
            <CardScroll active={body.active} light style={{ gap: 0 }}>
              {kind === 'roundup' ? null : meta}
              {drawn}
              <AlsoOn card={card} onOpened={body.onOpened} />
              <CardExtras card={card} onExtras={onExtras} />
              {card.reason ? (
                <View style={fs.why}><IconSparkles size={15} color={colors.accent2} style={{ marginTop: 3 }} /><T style={fs.whyText}>{card.reason}</T></View>
              ) : null}
              {open && card.url && !taste ? (
                <Pressable style={fs.open} onPress={openLink} accessibilityRole="link">
                  <IconExternalLink size={17} color={colors.muted} strokeWidth={1.75} />
                  <T size={15} weight={600} muted style={{ flexShrink: 1 }}>{open}</T>
                </Pressable>
              ) : null}
            </CardScroll>
          )}
        </CardTouch>
        <Animated.View pointerEvents="none" style={[fs.burst, burst]}>
          <IconHeartFilled size={84} color={deck ? INK : colors.red} />
        </Animated.View>
      </View>
      <View style={fs.acts}>
        {taste ? null : (
          <>
            <Pressable style={fs.act} onPress={() => { impact(); onSignal(card, card.liked ? 'unlike' : 'like') }} accessibilityRole="button" accessibilityState={{ selected: card.liked }}
              accessibilityLabel={fact ? (card.liked ? 'Kept: take it off the shelf' : 'Keep this fact') : card.liked ? 'Unlike' : 'Like'}>
              {card.liked ? <IconHeartFilled size={22} color={colors.red} /> : <IconHeart size={22} color={colors.text} strokeWidth={1.75} />}
              <T size={15} weight={600} maxFontSizeMultiplier={1.4}>{fact ? (card.liked ? 'Kept' : 'Keep') : card.liked ? 'Liked' : 'Like'}</T>
            </Pressable>
            <Pressable style={fs.act} onPress={() => onSignal(card, card.disliked ? 'undislike' : 'dislike')} accessibilityRole="button" accessibilityState={{ selected: card.disliked }} accessibilityLabel={card.disliked ? 'Take back thumbs down' : 'Not for me'}>
              {card.disliked ? <IconThumbDownFilled size={21} color={colors.text} /> : <IconThumbDown size={21} color={colors.muted} strokeWidth={1.75} />}
            </Pressable>
            <Pressable style={fs.act} onPress={chips} accessibilityRole="button" accessibilityLabel={card.chips.length ? 'Tell the Feed more. Noted' : 'Tell the Feed more'}>
              <IconDots size={21} color={card.chips.length ? colors.text : colors.muted} strokeWidth={card.chips.length ? 2.5 : 1.75} />
            </Pressable>
            <Pressable style={fs.act} onPress={chatAboutCard} accessibilityRole="button" accessibilityLabel="Chat about this card">
              <IconMessageCircle size={21} color={colors.muted} strokeWidth={1.75} />
            </Pressable>
          </>
        )}
        <View style={{ flex: 1 }} />
        <Pressable
          style={[fs.act, played && { height: 40, paddingHorizontal: 18, backgroundColor: look.color }]}
          hitSlop={played ? { top: 4, bottom: 4 } : undefined} onPress={onNext} accessibilityRole="button" accessibilityLabel="Next card"
        >
          {played ? <T size={16} weight={600} color={INK} maxFontSizeMultiplier={1.4}>Next</T> : null}
          <IconArrowDown size={played ? 18 : 23} color={played ? INK : colors.text} strokeWidth={2} />
        </Pressable>
      </View>
    </View>
  )
}

export default memo(FeedCardView)
