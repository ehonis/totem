// Each kind of card's icon, the web's web/src/feed/kindIcons.ts from the same set.
import IconArrowsShuffle from '@tabler/icons-react-native/dist/esm/icons/IconArrowsShuffle.mjs'
import IconBook from '@tabler/icons-react-native/dist/esm/icons/IconBook.mjs'
import IconBrandGithub from '@tabler/icons-react-native/dist/esm/icons/IconBrandGithub.mjs'
import IconBulb from '@tabler/icons-react-native/dist/esm/icons/IconBulb.mjs'
import IconCalendarEvent from '@tabler/icons-react-native/dist/esm/icons/IconCalendarEvent.mjs'
import IconHelpCircle from '@tabler/icons-react-native/dist/esm/icons/IconHelpCircle.mjs'
import IconLayoutRows from '@tabler/icons-react-native/dist/esm/icons/IconLayoutRows.mjs'
import IconMail from '@tabler/icons-react-native/dist/esm/icons/IconMail.mjs'
import IconMessageCircle from '@tabler/icons-react-native/dist/esm/icons/IconMessageCircle.mjs'
import IconNews from '@tabler/icons-react-native/dist/esm/icons/IconNews.mjs'
import IconPhotoSearch from '@tabler/icons-react-native/dist/esm/icons/IconPhotoSearch.mjs'
import IconPlayerPlay from '@tabler/icons-react-native/dist/esm/icons/IconPlayerPlay.mjs'
import IconRuler2 from '@tabler/icons-react-native/dist/esm/icons/IconRuler2.mjs'
import IconSchool from '@tabler/icons-react-native/dist/esm/icons/IconSchool.mjs'
import IconUser from '@tabler/icons-react-native/dist/esm/icons/IconUser.mjs'
import type { KnownCardType } from '../../lib/feed/types'

export const KIND_ICONS: Record<KnownCardType, typeof IconBulb> = {
  fact: IconBulb,
  onthisday: IconCalendarEvent,
  you: IconUser,
  quiz: IconHelpCircle,
  guess: IconRuler2,
  duel: IconLayoutRows,
  spot: IconPhotoSearch,
  post: IconMessageCircle,
  read: IconBook,
  video: IconPlayerPlay,
  roundup: IconNews,
  wildcard: IconArrowsShuffle,
  trending: IconBrandGithub,
  digest: IconMail,
  design: IconSchool,
  writing: IconSchool,
}
