<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { type HeroFallbackSlide, type UpNextViewModel, withImgWidth } from '../../lib/homeHelpers.ts';

export type HeroFallback = HeroFallbackSlide;

const props = defineProps<{
  slides: UpNextViewModel[];
  selectedIndex: number;
  fallbacks?: HeroFallbackSlide[];
  fallback?: HeroFallbackSlide | null;
}>();

const emit = defineEmits<{
  select: [index: number];
}>();

const brokenBackdrop = ref<Record<number, boolean>>({});
const brokenPoster = ref<Record<number, boolean>>({});
const pagerBtns = ref<HTMLButtonElement[]>([]);

const fallbackList = computed(() => {
  if (props.fallbacks?.length) return props.fallbacks.slice(0, 4);
  return props.fallback ? [props.fallback] : [];
});
const isDiscovery = computed(() => !props.slides.length && fallbackList.value.length > 0);
const totalSlides = computed(() =>
  props.slides.length ? Math.min(4, props.slides.length) : fallbackList.value.length,
);
const clampedIndex = computed(() => {
  const len = totalSlides.value;
  if (!len) return 0;
  return Math.max(0, Math.min(len - 1, props.selectedIndex));
});

const pagerItems = computed(() =>
  props.slides.length
    ? props.slides.slice(0, 4).map((s) => ({ id: s.item.video.id, title: s.item.video.title }))
    : fallbackList.value.map((f) => ({ id: f.video.id, title: f.video.title })),
);

const activeSlide = computed(() => (props.slides.length ? (props.slides[clampedIndex.value] ?? null) : null));
const activeFallback = computed(() => (!props.slides.length ? (fallbackList.value[clampedIndex.value] ?? null) : null));

const heroVideo = computed(() => activeSlide.value?.item.video ?? activeFallback.value?.video ?? null);
const rawBackdrop = computed(() => activeSlide.value?.item.backdrop ?? activeFallback.value?.backdrop ?? null);
const heroBackdrop = computed(() => {
  const id = heroVideo.value?.id;
  if (!rawBackdrop.value || (id != null && brokenBackdrop.value[id])) return null;
  return withImgWidth(rawBackdrop.value, 1920);
});
const heroPoster = computed(() => {
  const v = heroVideo.value;
  if (!v?.poster || brokenPoster.value[v.id]) return null;
  return withImgWidth(v.poster, 600);
});
const mobileBg = computed(() => heroPoster.value ?? heroBackdrop.value);

const heroKicker = computed(() => activeSlide.value?.kicker ?? '片库刚更新');
const heroFresh = computed(() => activeSlide.value?.fresh ?? false);
const heroMetaParts = computed(() => activeSlide.value?.metaParts ?? activeFallback.value?.metaParts ?? []);
const heroRating = computed(() => activeSlide.value?.ratingLabel ?? activeFallback.value?.ratingLabel ?? null);
const heroOverview = computed(() => activeSlide.value?.overview ?? activeFallback.value?.overview ?? null);
const heroProgressLabel = computed(() => activeSlide.value?.progressLabel ?? '');
const heroPct = computed(() => activeSlide.value?.pct ?? 0);
const heroPlayTo = computed(() => activeSlide.value?.playTo ?? (heroVideo.value ? `/play/${heroVideo.value.id}` : '/'));
const heroDetailTo = computed(
  () => activeSlide.value?.detailTo ?? (heroVideo.value ? `/v/${heroVideo.value.id}` : '/'),
);
const heroCta = computed(() => activeSlide.value?.ctaLabel ?? '开始看');

watch(totalSlides, (len) => {
  if (len > 0 && props.selectedIndex >= len) emit('select', 0);
});

function onPagerKeydown(e: KeyboardEvent, idx: number) {
  const total = pagerItems.value.length;
  if (total <= 1) return;
  let next: number | null = null;
  if (e.key === 'ArrowRight') next = (idx + 1) % total;
  else if (e.key === 'ArrowLeft') next = (idx - 1 + total) % total;
  if (next === null) return;
  e.preventDefault();
  emit('select', next);
  pagerBtns.value[next]?.focus();
}
</script>

<template>
  <section
    v-if="heroVideo"
    class="stage"
    :class="{ 'no-backdrop': !heroBackdrop, discovery: isDiscovery }"
    aria-labelledby="h-hero"
  >
    <!-- Desktop background: crisp widescreen backdrop OR warm obsidian cinema stage (zero blurry poster stretch) -->
    <Transition name="hero-bg-fade">
      <img
        v-if="heroBackdrop"
        :key="`bg-${heroVideo.id}`"
        class="stage-bg desktop-only"
        :src="heroBackdrop"
        alt=""
        referrerpolicy="no-referrer"
        @error="brokenBackdrop[heroVideo.id] = true"
      />
      <div v-else :key="`ambient-${heroVideo.id}`" class="stage-ambient desktop-only" aria-hidden="true" />
    </Transition>

    <!-- Mobile full-bleed portrait hero image (prefers crisp 2:3 vertical poster, zero horizontal crop) -->
    <Transition name="hero-bg-fade">
      <img
        v-if="mobileBg"
        :key="`mob-${heroVideo.id}`"
        class="stage-bg mobile-only"
        :src="mobileBg"
        alt=""
        referrerpolicy="no-referrer"
        @error="heroPoster ? (brokenPoster[heroVideo.id] = true) : (brokenBackdrop[heroVideo.id] = true)"
      />
      <div v-else :key="`mob-ambient-${heroVideo.id}`" class="stage-ambient mobile-only" aria-hidden="true" />
    </Transition>

    <div class="stage-shade" aria-hidden="true" />

    <div class="container stage-inner">
      <Transition name="hero-copy-swap" mode="out-in">
        <div :key="heroVideo.id" class="hero-copy">
          <span class="kicker" :class="{ fresh: heroFresh }">{{ heroKicker }}</span>
          <h1 id="h-hero" class="title-serif">{{ heroVideo.title }}</h1>
          <p v-if="heroMetaParts.length || heroRating" class="hero-meta">
            <template v-for="(part, i) in heroMetaParts" :key="`${part}-${i}`">
              <span v-if="i > 0" class="sep" aria-hidden="true">·</span>
              <span>{{ part }}</span>
            </template>
            <template v-if="heroRating">
              <span v-if="heroMetaParts.length" class="sep" aria-hidden="true">·</span>
              <span class="hero-rating mono" :aria-label="`评分 ${heroRating}`">★ {{ heroRating }}</span>
            </template>
          </p>
          <p v-if="heroOverview" class="hero-overview">{{ heroOverview }}</p>
          <div v-if="heroProgressLabel" class="hero-prog">
            <div class="hero-prog-row mono">
              <span>{{ heroProgressLabel }}</span>
              <span class="faint">{{ heroPct }}%</span>
            </div>
            <span class="bar" aria-hidden="true"><i :style="{ width: `${heroPct}%` }" /></span>
          </div>
          <div class="hero-actions">
            <RouterLink :to="heroPlayTo" class="btn primary pill-lg">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
              </svg>
              <span>{{ heroCta }}</span>
            </RouterLink>
            <RouterLink :to="heroDetailTo" class="btn glass pill-lg">
              <span class="desktop-label">详情与选集</span>
              <span class="mobile-label">详情</span>
            </RouterLink>
          </div>
        </div>
      </Transition>

      <!-- Right-side stage: crisp 2:3 vertical poster when no backdrop + manual bottom-right pager -->
      <div class="stage-side">
        <Transition name="hero-poster-swap" mode="out-in">
          <div v-if="!heroBackdrop && heroPoster" :key="`poster-${heroVideo.id}`" class="stage-poster-card desktop-only">
            <img :src="heroPoster" :alt="heroVideo.title" referrerpolicy="no-referrer" @error="brokenPoster[heroVideo.id] = true" />
          </div>
        </Transition>

        <div v-if="pagerItems.length > 1" class="hero-pager desktop-only" role="tablist" aria-label="切换主视觉">
          <button
            v-for="(item, idx) in pagerItems"
            :key="item.id"
            :ref="(el) => { if (el) pagerBtns[idx] = el as HTMLButtonElement; }"
            type="button"
            role="tab"
            class="pager-dot"
            :class="{ on: idx === clampedIndex }"
            :aria-selected="idx === clampedIndex"
            @click="emit('select', idx)"
            @keydown="onPagerKeydown($event, idx)"
          >
            <span class="pip" aria-hidden="true" />
            <span class="pager-name">{{ item.title }}</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stage {
  position: relative;
  width: 100%;
  height: clamp(560px, 64vh, 720px);
  min-height: 560px;
  max-height: 720px;
  overflow: hidden;
  background: var(--bg);
  display: flex;
  align-items: flex-end;
}
.stage.discovery {
  height: clamp(460px, 55vh, 580px);
  min-height: 460px;
  max-height: 580px;
}
.stage-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 20%;
}
.stage-ambient {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(ellipse 56% 62% at 74% 36%, rgb(var(--accent-rgb) / 0.16), transparent 64%),
    radial-gradient(ellipse 44% 54% at 28% 70%, rgb(130 159 255 / 0.08), transparent 60%),
    linear-gradient(128deg, var(--bg) 0%, var(--surface) 48%, var(--surface-2) 84%, var(--bg) 100%);
}
.stage-shade {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(90deg, var(--bg) 0%, rgb(var(--bg-rgb) / 0.88) 34%, rgb(var(--bg-rgb) / 0.38) 64%, rgb(var(--bg-rgb) / 0.14) 100%),
    linear-gradient(0deg, var(--bg) 0%, rgb(var(--bg-rgb) / 0.72) 24%, transparent 56%);
  pointer-events: none;
}

.stage-inner {
  position: relative;
  z-index: 2;
  width: 100%;
  padding-top: 94px;
  padding-bottom: 40px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 32px;
}
.stage.discovery .stage-inner {
  padding-top: 84px;
  padding-bottom: 32px;
}
.hero-copy {
  max-width: 600px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.kicker {
  align-self: flex-start;
  height: 25px;
  padding: 0 11px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  background: rgb(var(--ink-rgb) / 0.12);
  border: 1px solid rgb(var(--ink-rgb) / 0.14);
  backdrop-filter: blur(8px);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
}
.kicker.fresh {
  background: var(--accent);
  border-color: transparent;
  color: var(--accent-ink);
  font-weight: 700;
}
.hero-copy h1 {
  margin: 0;
  font-size: clamp(32px, 3.6vw, 48px);
  line-height: 1.13;
  letter-spacing: -0.02em;
  color: var(--text);
  text-shadow: 0 4px 22px rgb(0 0 0 / 0.5);
}
.hero-meta {
  margin: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
  color: #c5ccd8;
  font-variant-numeric: tabular-nums;
}
.hero-meta .sep { color: var(--text-3); }
.hero-rating { color: var(--accent-text); font-weight: 600; }
.hero-overview {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: #b7bfcd;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.hero-prog {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 360px;
  margin-top: 2px;
}
.hero-prog-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
  color: #c5ccd8;
}
.bar {
  display: block;
  height: 4px;
  border-radius: 999px;
  background: rgb(var(--ink-rgb) / 0.18);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: var(--accent-text);
  border-radius: 999px;
  transition: width var(--t-slow) var(--ease);
}
.hero-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 11px;
  margin-top: 6px;
}
.btn.pill-lg {
  min-height: 44px;
  padding: 0 22px;
  border-radius: 999px;
  font-size: 15px;
}
.btn.glass {
  background: rgb(var(--ink-rgb) / 0.1);
  border-color: rgb(var(--ink-rgb) / 0.16);
  backdrop-filter: blur(12px);
  box-shadow: none;
  color: var(--text);
}
.btn.glass:hover {
  background: rgb(var(--ink-rgb) / 0.18);
  border-color: rgb(var(--ink-rgb) / 0.26);
}

.stage-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 20px;
  flex: none;
}
.stage-poster-card {
  width: clamp(228px, 18vw, 272px);
  aspect-ratio: 2 / 3;
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: 0 24px 60px rgb(0 0 0 / 0.62), 0 0 0 1px rgb(var(--ink-rgb) / 0.16);
}
.stage.discovery .stage-poster-card {
  width: clamp(196px, 15vw, 232px);
}
.stage-poster-card img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.hero-pager {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.68);
  border: 1px solid var(--line);
  backdrop-filter: blur(12px);
}
.pager-dot {
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease);
}
.pager-dot:hover { color: var(--text); }
.pager-dot.on {
  background: var(--surface-3);
  color: var(--text);
  font-weight: 600;
}
.pager-dot .pip {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--text-3);
  flex: none;
}
.pager-dot.on .pip { background: var(--accent); }
.pager-name {
  max-width: 7em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-only,
.mobile-label { display: none; }

/* Transitions */
.hero-bg-fade-enter-active, .hero-bg-fade-leave-active { transition: opacity 340ms var(--ease); }
.hero-bg-fade-enter-from, .hero-bg-fade-leave-to { opacity: 0; }
.hero-poster-swap-enter-active, .hero-poster-swap-leave-active { transition: opacity 220ms var(--ease), transform 240ms var(--ease); }
.hero-poster-swap-enter-from { opacity: 0; transform: translateY(8px) scale(0.98); }
.hero-poster-swap-leave-to { opacity: 0; transform: translateY(-6px) scale(0.98); }
.hero-copy-swap-enter-active { transition: opacity 220ms var(--ease), transform 240ms var(--ease); }
.hero-copy-swap-leave-active { transition: opacity 110ms ease; }
.hero-copy-swap-enter-from { opacity: 0; transform: translateY(8px); }
.hero-copy-swap-leave-to { opacity: 0; }

@media (max-width: 960px) {
  .stage { height: auto; max-height: none; }
  .stage-inner {
    flex-direction: column;
    align-items: flex-start;
    gap: 20px;
  }
  .stage-side {
    width: 100%;
    align-items: flex-start;
  }
  .stage-poster-card { display: none; }
  .hero-pager { flex-wrap: wrap; max-width: 100%; }
  .pager-name { max-width: 6em; }
}
@media (min-width: 761px) and (max-width: 860px) {
  .stage-inner { padding-top: 158px; }
}

@media (max-width: 760px) {
  .desktop-only,
  .desktop-label { display: none; }
  .mobile-only,
  .mobile-label { display: inline; }
  .stage-bg.mobile-only,
  .stage-ambient.mobile-only { display: block; }

  .stage {
    height: auto;
    min-height: 440px;
    max-height: none;
  }
  .stage.discovery {
    height: auto;
    min-height: 400px;
    max-height: none;
  }
  .stage-bg.mobile-only {
    object-position: center 20%;
  }
  .stage-shade {
    background:
      linear-gradient(180deg, rgb(var(--bg-rgb) / 0.7) 0%, transparent 28%, rgb(var(--bg-rgb) / 0.48) 58%, var(--bg) 100%);
  }
  .stage-inner {
    padding-top: 76px;
    padding-bottom: 18px;
    flex-direction: column;
    align-items: stretch;
  }
  .hero-copy { max-width: none; gap: 8px; }
  .hero-copy h1 { font-size: 30px; }
  .hero-meta { font-size: 12.5px; gap: 6px; }
  .hero-overview { display: none; }
  .hero-prog { max-width: none; }
  .hero-prog-row { font-size: 12px; }
  .bar { height: 3px; }
  .hero-actions { gap: 8px; margin-top: 4px; }
  .hero-actions .btn.primary { flex: 1; justify-content: center; }
  .hero-actions .btn.glass { padding: 0 16px; }
}

@media (prefers-reduced-motion: reduce) {
  .hero-bg-fade-enter-active, .hero-bg-fade-leave-active,
  .hero-poster-swap-enter-active, .hero-poster-swap-leave-active,
  .hero-copy-swap-enter-active, .hero-copy-swap-leave-active { transition: none; }
}
</style>
