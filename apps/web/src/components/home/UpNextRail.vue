<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { sliceRailPage, withImgWidth, type UpNextViewModel } from '../../lib/homeHelpers.ts';

const props = defineProps<{
  items: UpNextViewModel[];
  browseSlug?: string;
}>();

const page = ref(0);
const pageSize = ref(4);
const brokenBg = ref<Record<number, boolean>>({});
const brokenPoster = ref<Record<number, boolean>>({});

let mqlTablet: MediaQueryList | null = null;
function syncPageSize() {
  pageSize.value = mqlTablet?.matches ? 2 : 4;
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mqlTablet = window.matchMedia('(max-width: 1024px)');
    syncPageSize();
    mqlTablet.addEventListener('change', syncPageSize);
  }
});
onBeforeUnmount(() => {
  mqlTablet?.removeEventListener('change', syncPageSize);
});

const paged = computed(() => sliceRailPage(props.items, page.value, pageSize.value));

watch(
  () => paged.value.page,
  (p) => {
    if (p !== page.value) page.value = p;
  },
);

const useBackdrop = (vm: UpNextViewModel) => Boolean(vm.hasBackdrop && vm.item.backdrop && !brokenBg.value[vm.item.video.id]);
const usePoster = (vm: UpNextViewModel) => Boolean(vm.item.video.poster && !brokenPoster.value[vm.item.video.id]);
</script>

<template>
  <section v-if="items.length" class="upnext-sec" aria-labelledby="h-upnext">
    <div class="rail-head">
      <div class="rail-head-left">
        <h2 id="h-upnext">接着看</h2>
        <span class="count-pill mono">{{ items.length }}</span>
      </div>
      <div class="rail-head-right">
        <template v-if="paged.totalPages > 1">
          <span class="page-ind mono desktop-only">{{ paged.page + 1 }} / {{ paged.totalPages }}</span>
          <button
            type="button"
            class="rail-arrow desktop-only"
            :disabled="!paged.hasPrev"
            aria-label="上一批接着看"
            @click="page = paged.page - 1"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            class="rail-arrow desktop-only"
            :disabled="!paged.hasNext"
            aria-label="下一批接着看"
            @click="page = paged.page + 1"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </template>
        <RouterLink to="/following" class="more-link">全部在追 →</RouterLink>
      </div>
    </div>

    <!-- Desktop / Tablet: 4-col (2-col on tablet) direct-play cards with dual backdrop / composite vertical-poster mode -->
    <div class="upnext-grid desktop-only">
      <article v-for="vm in paged.items" :key="vm.item.video.id" class="un-card" :class="{ fresh: vm.fresh }">
        <RouterLink :to="vm.playTo" class="un-media" :class="useBackdrop(vm) ? 'still' : 'composite'" :aria-label="`${vm.item.video.title}，${vm.ctaLabel}`">
          <template v-if="useBackdrop(vm)">
            <img
              class="still-img"
              :src="withImgWidth(vm.item.backdrop, 780)!"
              alt=""
              loading="lazy"
              referrerpolicy="no-referrer"
              @error="brokenBg[vm.item.video.id] = true"
            />
            <span class="still-scrim" aria-hidden="true" />
            <span class="corner-tag mono" :class="{ fresh: vm.fresh }">{{ vm.cornerTag }}</span>
          </template>
          <template v-else>
            <div class="comp-poster">
              <img
                v-if="usePoster(vm)"
                :src="withImgWidth(vm.item.video.poster, 400)!"
                alt=""
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="brokenPoster[vm.item.video.id] = true"
              />
              <span v-else class="comp-fallback title-serif" aria-hidden="true">{{ vm.item.video.title.slice(0, 2) }}</span>
            </div>
            <div class="comp-meta">
              <span class="comp-pill mono" :class="{ fresh: vm.fresh }">{{ vm.cornerTag }}</span>
              <span class="comp-cta">{{ vm.ctaLabel }}</span>
              <span v-if="vm.progressLabel" class="comp-sub mono">{{ vm.progressLabel }}</span>
            </div>
          </template>

          <span class="play-pill" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" />
            </svg>
          </span>
          <span class="edge-prog" aria-hidden="true"><i :style="{ width: `${vm.pct}%` }" /></span>
        </RouterLink>

        <div class="un-body">
          <RouterLink :to="vm.playTo" class="un-text">
            <span class="un-title">{{ vm.item.video.title }}</span>
            <span class="un-sub mono" :class="{ fresh: vm.fresh }">{{ vm.cardSub }}</span>
          </RouterLink>
          <RouterLink :to="vm.detailTo" class="un-info-btn" title="详情与选集" :aria-label="`${vm.item.video.title} 详情与选集`">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 16v-4M12 8h.01" />
            </svg>
          </RouterLink>
        </div>
      </article>
    </div>

    <!-- Mobile (≤ 760px): 112px crisp 2:3 vertical poster horizontal direct-play rail (omits info button) -->
    <div class="mob-rail mobile-only">
      <RouterLink
        v-for="vm in items"
        :key="vm.item.video.id"
        :to="vm.playTo"
        class="mob-card"
      >
        <div class="mob-cover">
          <img
            v-if="usePoster(vm)"
            :src="withImgWidth(vm.item.video.poster, 400)!"
            :alt="vm.item.video.title"
            loading="lazy"
            referrerpolicy="no-referrer"
            @error="brokenPoster[vm.item.video.id] = true"
          />
          <span v-else class="mob-fallback title-serif" aria-hidden="true">{{ vm.item.video.title.slice(0, 2) }}</span>
          <span v-if="vm.fresh" class="mob-fresh mono">{{ vm.cornerTag }}</span>
          <span class="edge-prog" aria-hidden="true"><i :style="{ width: `${vm.pct}%` }" /></span>
        </div>
        <span class="mob-title">{{ vm.item.video.title }}</span>
        <span class="mob-sub mono" :class="{ fresh: vm.fresh }">{{ vm.fresh ? vm.ctaLabel : vm.cornerTag }}</span>
      </RouterLink>
    </div>
  </section>

  <!-- Compact single-row onboarding strip when upNext is empty -->
  <section v-else class="empty-strip" aria-labelledby="h-start">
    <div class="empty-copy">
      <h2 id="h-start">接着看会排在这里</h2>
      <p class="faint">看到一半的剧或追剧更新的新集，都会直接出现在这里一步续播。</p>
    </div>
    <div class="empty-ops">
      <RouterLink v-if="browseSlug" :to="`/browse/${browseSlug}`" class="btn small">按分类找剧</RouterLink>
      <RouterLink to="/search" class="btn ghost small">搜索片名</RouterLink>
    </div>
  </section>
</template>

<style scoped>
.upnext-sec { display: flex; flex-direction: column; gap: 14px; }
.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.rail-head-left { display: flex; align-items: center; gap: 10px; }
.rail-head h2 {
  margin: 0;
  font-family: var(--serif);
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.015em;
}
.count-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: 11.5px;
  font-weight: 600;
}
.rail-head-right { display: flex; align-items: center; gap: 8px; }
.page-ind { font-size: 12px; color: var(--text-3); margin-right: 2px; }
.rail-arrow {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
  padding: 0;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.rail-arrow:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
  border-color: var(--line-strong);
}
.rail-arrow:disabled { opacity: 0.35; cursor: not-allowed; }
.more-link {
  font-size: 13px;
  color: var(--text-2);
  white-space: nowrap;
  margin-left: 4px;
}
.more-link:hover { color: var(--accent-text); }

.upnext-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}
.un-card {
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line-soft);
  box-shadow: var(--rim);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  transition: transform var(--t-mid) var(--ease), border-color var(--t-mid) var(--ease), box-shadow var(--t-mid) var(--ease);
}
.un-card:hover {
  transform: translateY(-2px);
  border-color: var(--accent-border);
  box-shadow: var(--shadow-md);
}
.un-card.fresh { border-color: rgb(var(--accent-rgb) / 0.28); }

.un-media {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--surface-2);
  display: block;
}
.still-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 320ms var(--ease);
}
.un-card:hover .still-img { transform: scale(1.04); }
.still-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgb(var(--bg-rgb) / 0.08) 36%, rgb(var(--bg-rgb) / 0.82) 100%);
  pointer-events: none;
}
.corner-tag {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  height: 21px;
  padding: 0 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  background: rgb(var(--bg-rgb) / 0.78);
  border: 1px solid rgb(var(--ink-rgb) / 0.14);
  color: var(--text);
}
.corner-tag.fresh {
  background: var(--accent);
  border-color: transparent;
  color: var(--accent-ink);
  font-weight: 700;
}

/* Composite mode when backdrop is null: crisp 2:3 vertical poster on left + dark info panel on right */
.un-media.composite {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  background: linear-gradient(135deg, var(--surface-2) 0%, var(--surface-0) 100%);
}
.comp-poster {
  height: 100%;
  aspect-ratio: 2 / 3;
  flex: none;
  border-radius: var(--r-xs);
  overflow: hidden;
  background: var(--surface-3);
  box-shadow: 0 4px 12px rgb(0 0 0 / 0.45), inset 0 0 0 1px rgb(var(--ink-rgb) / 0.12);
  display: grid;
  place-items: center;
}
.comp-poster img { width: 100%; height: 100%; object-fit: cover; }
.comp-fallback { font-size: 20px; color: var(--text-3); }
.comp-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 34px;
}
.comp-pill {
  align-self: flex-start;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  background: rgb(var(--ink-rgb) / 0.1);
  color: var(--text-2);
}
.comp-pill.fresh {
  background: var(--accent);
  color: var(--accent-ink);
  font-weight: 700;
}
.comp-cta {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.comp-sub {
  font-size: 11px;
  color: var(--text-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.play-pill {
  position: absolute;
  right: 9px;
  bottom: 10px;
  z-index: 2;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: rgb(var(--bg-rgb) / 0.82);
  border: 1px solid rgb(var(--ink-rgb) / 0.24);
  color: var(--text);
  display: grid;
  place-items: center;
  transition: background-color var(--t-fast) var(--ease), color var(--t-fast) var(--ease), transform var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}
.un-card:hover .play-pill {
  background: var(--accent);
  border-color: transparent;
  color: var(--accent-ink);
  transform: scale(1.06);
}
.edge-prog {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  z-index: 3;
  background: rgb(255 255 255 / 0.16);
}
.edge-prog i {
  display: block;
  height: 100%;
  background: var(--accent-text);
}

.un-body {
  padding: 10px 12px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.un-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.un-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color var(--t-fast) var(--ease);
}
.un-card:hover .un-title { color: var(--accent-text); }
.un-sub {
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.un-sub.fresh { color: var(--accent-text); font-weight: 500; }
.un-info-btn {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--r-xs);
  border: 1px solid var(--line-soft);
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
  transition: color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}
.un-info-btn:hover {
  color: var(--text);
  border-color: var(--line);
  background: var(--surface-2);
}

/* Empty onboarding strip */
.empty-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 16px 20px;
  border-radius: var(--r-md);
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: var(--rim);
}
.empty-copy { display: flex; flex-direction: column; gap: 2px; }
.empty-copy h2 { margin: 0; font-size: 16px; font-weight: 600; }
.empty-copy p { margin: 0; font-size: 13px; }
.empty-ops { display: flex; align-items: center; gap: 8px; }

/* Mobile horizontal vertical-poster rail */
.mobile-only { display: none; }
.mob-rail {
  gap: 10px;
  overflow-x: auto;
  scrollbar-width: none;
  margin: 0 -14px;
  padding: 2px 14px;
}
.mob-rail::-webkit-scrollbar { display: none; }
.mob-card {
  flex: 0 0 112px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.mob-cover {
  position: relative;
  width: 112px;
  aspect-ratio: 2 / 3;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--surface-2);
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.4), inset 0 0 0 1px rgb(var(--ink-rgb) / 0.1);
  display: grid;
  place-items: center;
}
.mob-cover img { width: 100%; height: 100%; object-fit: cover; }
.mob-fallback { font-size: 24px; color: var(--text-3); }
.mob-fresh {
  position: absolute;
  top: 6px;
  left: 6px;
  z-index: 2;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--accent);
  color: var(--accent-ink);
  font-size: 10px;
  font-weight: 700;
  line-height: 1.4;
}
.mob-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mob-sub {
  font-size: 11px;
  color: var(--text-3);
  margin-top: -3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mob-sub.fresh { color: var(--accent-text); font-weight: 500; }

@media (max-width: 1024px) {
  .upnext-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .desktop-only { display: none; }
  .mobile-only { display: flex; }
  .rail-head h2 { font-size: 18px; }
  .more-link {
    display: inline-flex;
    align-items: center;
    min-height: 40px;
    padding: 0 4px;
  }
  .empty-strip { padding: 14px 16px; }
  .empty-ops .btn { min-height: 40px; padding: 0 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .un-card, .still-img, .play-pill { transition: none; }
  .un-card:hover, .un-card:hover .still-img, .un-card:hover .play-pill { transform: none; }
}
</style>
