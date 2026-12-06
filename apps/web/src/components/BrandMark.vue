<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number;
    variant?: 'solid' | 'surface' | 'subtle';
  }>(),
  {
    size: 26,
    variant: 'solid',
  },
);
</script>

<template>
  <span class="brand-mark" :class="variant" :style="{ '--bm-size': `${size}px` }" aria-hidden="true">
    <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
      <!-- Left V cinema beam -->
      <path
        class="bm-beam"
        d="M15.5 16H25.8C26.9 16 27.9 16.7 28.3 17.7L36.2 38.2L29.6 49.2C28.8 50.6 26.7 50.5 26 49L14.1 18.5C13.6 17.2 14.3 16 15.5 16Z"
      />
      <!-- Right luminous play-prism facet -->
      <path
        class="bm-prism"
        d="M28.5 49.5L50.4 32.1C51.9 30.9 51.9 28.6 50.3 27.4L37.2 17C35.9 16 34.1 16.6 33.7 18.2L26.8 47.6C26.5 49.1 27.5 50.3 28.5 49.5Z"
      />
    </svg>
  </span>
</template>

<style scoped>
.brand-mark {
  display: inline-grid;
  place-items: center;
  width: var(--bm-size);
  height: var(--bm-size);
  border-radius: calc(var(--bm-size) * 0.27);
  flex: none;
  transition: transform var(--t-fast) var(--ease), box-shadow var(--t-fast) var(--ease);
}
.brand-mark svg {
  width: 100%;
  height: 100%;
  display: block;
}

/* Top nav & compact badges: crisp silver-white tile + deep ink prism */
.brand-mark.solid {
  background: var(--accent);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.55), 0 2px 10px var(--accent-glow);
}
.brand-mark.solid .bm-beam {
  fill: var(--accent-ink);
  fill-opacity: 0.36;
}
.brand-mark.solid .bm-prism {
  fill: var(--accent-ink);
}

/* Auth / larger lockup: dark obsidian tile + luminous silver-ice & white prism */
.brand-mark.surface {
  background: linear-gradient(155deg, var(--surface-3) 0%, var(--surface-0) 100%);
  border: 1px solid var(--line-strong);
  box-shadow: var(--rim), 0 6px 18px rgb(0 0 0 / 0.42);
}
.brand-mark.surface .bm-beam {
  fill: var(--accent-text);
  fill-opacity: 0.5;
}
.brand-mark.surface .bm-prism {
  fill: var(--text);
}

/* Footer / low-emphasis mark */
.brand-mark.subtle {
  background: var(--accent-soft);
  border: 1px solid rgb(var(--accent-rgb) / 0.18);
}
.brand-mark.subtle .bm-beam {
  fill: var(--accent-text);
  fill-opacity: 0.45;
}
.brand-mark.subtle .bm-prism {
  fill: var(--accent-text);
}
</style>
