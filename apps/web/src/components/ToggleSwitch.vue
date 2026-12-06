<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    label: string;
    disabled?: boolean;
    size?: 'sm' | 'md';
  }>(),
  { disabled: false, size: 'md' },
);

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

function toggle() {
  if (props.disabled) return;
  emit('update:modelValue', !props.modelValue);
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="vh-switch"
    :class="[size, { on: modelValue }]"
    :aria-checked="modelValue"
    :aria-label="label"
    :disabled="disabled"
    @click="toggle"
  >
    <span class="vh-switch-knob" aria-hidden="true" />
  </button>
</template>

<style scoped>
.vh-switch {
  flex: none;
  width: 44px;
  height: 24px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  transition: background-color var(--t-fast) var(--ease), border-color var(--t-fast) var(--ease);
}

.vh-switch.sm {
  width: 40px;
  height: 22px;
}

.vh-switch-knob {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--text-3);
  transition: transform var(--t-fast) var(--ease), background-color var(--t-fast) var(--ease);
}

.vh-switch.sm .vh-switch-knob {
  width: 16px;
  height: 16px;
}

.vh-switch.on {
  background: var(--accent);
  border-color: var(--accent);
}

.vh-switch.on .vh-switch-knob {
  transform: translateX(20px);
  background: var(--accent-ink);
}

.vh-switch.sm.on .vh-switch-knob {
  transform: translateX(18px);
}

.vh-switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (prefers-reduced-motion: reduce) {
  .vh-switch,
  .vh-switch-knob {
    transition: none;
  }
}
</style>
