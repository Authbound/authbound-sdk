<script setup lang="ts">
// The callbacks print what the page receives, so the check can look for fields that must not arrive.
const show = (name: string) => (value: unknown) => console.log(`[cb] ${name}`, JSON.stringify(value), String(value), Object.keys(value ?? {}).join(","));
</script>
<template>
  <main><AuthboundVerificationWall title="Verify" subtitle="Scan" :on-verified="show('verified')" :on-failed="show('failed')"><h1>You are verified</h1></AuthboundVerificationWall></main>
</template>
