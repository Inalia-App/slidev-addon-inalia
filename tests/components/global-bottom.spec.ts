import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GlobalBottom from '../../global-bottom.vue'

const mocks = vi.hoisted(() => ({
  currentSlideRouteValue: {
    meta: { slide: { frontmatter: {} } },
  } as any,
  configs: {} as any,
  confetti: vi.fn(),
  listen: vi.fn(),
  stopListening: vi.fn(),
  run: vi.fn(),
  talk: null as any,
}))

vi.mock('canvas-confetti', () => ({ default: mocks.confetti }))

vi.mock('@slidev/client', async () => {
  const { computed } = await import('vue')

  return {
    useNav: () => ({
      currentSlideRoute: computed(() => mocks.currentSlideRouteValue),
    }),
    get configs() {
      return mocks.configs
    },
  }
})

vi.mock('../../composables/useInaliaTalk', () => ({
  useInaliaTalk: () => ({
    run: mocks.run,
    talk: mocks.talk,
  }),
}))

function mountComponent() {
  return mount(GlobalBottom, {
    global: {
      stubs: {
        InaliaAudienceQuestionHighlighted: true,
        InaliaLiveReactions: {
          name: 'InaliaLiveReactions',
          props: ['disabled', 'maxEmojis'],
          template: '<div data-testid="live-reactions" />',
        },
        InaliaRunToContinue: true,
      },
    },
  })
}

describe('global-bottom', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('Echo', { private: vi.fn(() => mocks) })
    mocks.configs = {}
    mocks.talk = null
    mocks.currentSlideRouteValue = {
      meta: { slide: { frontmatter: {} } },
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('fires from both corners only on a talk signal, even with emoji disabled', () => {
    mocks.talk = { id: 42, slidev: {} }
    mocks.configs = { inalia: { emoji: false } }
    const wrapper = mountComponent()
    expect(window.Echo.private).toHaveBeenCalledWith('talks.42')
    expect(mocks.listen).toHaveBeenCalledWith('ConfettiRequested', expect.any(Function))
    expect(mocks.confetti).not.toHaveBeenCalled()
    const burst = mocks.listen.mock.calls[0]![1]
    burst()
    burst()
    expect(mocks.confetti).toHaveBeenCalledTimes(2)
    for (const x of [0, 1]) {
      expect(mocks.confetti).toHaveBeenCalledWith(expect.objectContaining({ origin: { x, y: 1 }, disableForReducedMotion: true }))
    }
    wrapper.unmount()
    expect(mocks.stopListening).toHaveBeenCalledWith('ConfettiRequested', burst)
  })

  it('does not subscribe in static mode', () => {
    mountComponent()
    expect(window.Echo.private).not.toHaveBeenCalled()
  })

  it('shows a debug badge with the debug icon when demo mode is enabled', () => {
    mocks.talk = { demo_mode: true, slidev: {} }

    const wrapper = mountComponent()
    const badge = wrapper.get('[role="status"]')

    expect(badge.text()).toBe('Debug mode enabled')
    expect(badge.find('[class="i-carbon:debug"]').attributes('aria-hidden')).toBe('true')
    expect(badge.classes()).toContain('pointer-events-none')
  })

  it.each([null, { demo_mode: false, slidev: {} }])('hides the debug badge when demo mode is not enabled (%s)', (talk) => {
    mocks.talk = talk

    expect(mountComponent().find('[role="status"]').exists()).toBe(false)
  })

  it.each([
    { root: undefined, slide: undefined, disabled: false, limit: undefined },
    { root: true, slide: undefined, disabled: false, limit: undefined },
    { root: false, slide: undefined, disabled: true, limit: undefined },
    { root: false, slide: true, disabled: false, limit: undefined },
    { root: false, slide: {}, disabled: false, limit: undefined },
    { root: {}, slide: undefined, disabled: false, limit: undefined },
    { root: { limit: 5 }, slide: undefined, disabled: false, limit: 5 },
    { root: { limit: 5 }, slide: false, disabled: true, limit: 5 },
    { root: { limit: 5 }, slide: true, disabled: false, limit: 5 },
    { root: { limit: 0 }, slide: undefined, disabled: false, limit: 0 },
    { root: null, slide: undefined, disabled: false, limit: undefined },
    { root: undefined, slide: false, disabled: true, limit: undefined },
  ])('resolves root $root and slide $slide', ({ root, slide, disabled, limit }) => {
    mocks.configs = { inalia: { emoji: root } }
    mocks.currentSlideRouteValue.meta.slide.frontmatter = { inalia: { emoji: slide } }

    const wrapper = mountComponent()
    const reactions = wrapper.findComponent({ name: 'InaliaLiveReactions' })

    expect(reactions.props('disabled')).toBe(disabled)
    expect(reactions.props('maxEmojis')).toBe(limit)
  })
})
