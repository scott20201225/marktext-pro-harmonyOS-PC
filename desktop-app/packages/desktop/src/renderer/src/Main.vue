<script setup lang="ts">
import OhosContextMenu from './components/OhosContextMenu.vue'
</script>

<template>
  <div id="app">
    <!-- This router-view will render either App component (/editor) or Preference component (/preference) -->
    <router-view />
    <OhosContextMenu />
  </div>
</template>
