<script lang="ts" setup>
import { configs, useNav } from '@slidev/client'
import { computed, onMounted, onUnmounted } from 'vue'
import InaliaAudienceQuestionHighlighted from './components/InaliaAudienceQuestionHighlighted.vue'
import InaliaLiveReactions from './components/InaliaLiveReactions.vue'
import InaliaRunToContinue from './components/InaliaRunToContinue.vue'
import { useInaliaTalk } from './composables/useInaliaTalk'
import { talkChannel } from './utils/channels'
import { createConfettiBurst } from './utils/confetti'
import { EVENT_CONFETTI_REQUESTED } from './utils/events'

const { talk, run } = useInaliaTalk()
const { currentSlideRoute } = useNav()

let stopConfetti: (() => void) | undefined
onMounted(() => {
  if (!talk)
    return

  const channel = window.Echo.private(talkChannel(talk.id))
  const burst = createConfettiBurst()
  channel.listen(EVENT_CONFETTI_REQUESTED, burst)
  stopConfetti = () => channel.stopListening(EVENT_CONFETTI_REQUESTED, burst)
})
onUnmounted(() => stopConfetti?.())

const emojiConfig = computed(() => configs.inalia?.emoji)
const emojiLimit = computed(() => typeof emojiConfig.value === 'object' && emojiConfig.value !== null ? emojiConfig.value.limit : undefined)
const isEmojiDisabled = computed(() => {
  const slideEmoji = (currentSlideRoute.value.meta.slide as any).frontmatter?.inalia?.emoji
  return (slideEmoji ?? emojiConfig.value) === false
})
</script>

<template>
  <div
    v-if="talk?.demo_mode"
    role="status"
    class="absolute top-2 inset-x-0 z-50 flex justify-center pointer-events-none"
  >
    <div class="flex items-center gap-1.5 rounded-full bg-amber-100 text-amber-900 px-3 py-1 text-xs font-medium shadow-sm">
      <span class="i-carbon:debug" aria-hidden="true" />
      <span>Debug mode enabled</span>
    </div>
  </div>
  <InaliaLiveReactions :disabled="isEmojiDisabled" :max-emojis="emojiLimit" class="w-full h-full relative" />
  <InaliaAudienceQuestionHighlighted class="absolute inset-0" />
  <InaliaRunToContinue v-if="talk?.slidev.run_to_continue" class="absolute z-10 bottom-0 inset-x-0" @run="run" />
</template>
