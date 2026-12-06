<template>
  <div class="container page nf-wrap">
    <section class="card nf">
      <span class="nf-code title-serif" aria-hidden="true">404</span>
      <h1 class="title-serif">找不到这个页面</h1>
      <p class="muted">可能链接已过期、影片已被合并，或者地址输入有误。</p>
      <div class="nf-ops">
        <RouterLink to="/" class="btn primary">回到首页</RouterLink>
        <RouterLink to="/search" class="btn">搜索片库</RouterLink>
      </div>
    </section>
  </div>
</template>

<style scoped>
.nf-wrap {
  min-height: 62vh;
  display: grid;
  place-items: center;
}
.nf {
  width: min(520px, 100%);
  padding: 52px 32px;
  border-radius: var(--r-xl);
  text-align: center;
  display: grid;
  justify-items: center;
  gap: 10px;
  background: radial-gradient(ellipse 70% 60% at 50% 0%, rgb(var(--accent-rgb) / 0.1), transparent 72%), var(--surface);
}
.nf-code {
  font-size: 72px;
  line-height: 1;
  color: var(--accent-text);
  opacity: 0.9;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}
h1 { margin: 4px 0 0; font-size: 24px; }
p { margin: 0; max-width: 360px; font-size: 14px; }
.nf-ops { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 12px; }
.nf-ops .btn { border-radius: 999px; padding: 0 20px; }
</style>
