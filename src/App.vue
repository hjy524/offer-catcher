<template>
  <div class="app-container">
    <NavHeader />
    <router-view v-slot="{ Component }">
      <transition name="fade" mode="out-in">
        <component :is="Component" :key="userStore.user?.id || 'guest'" />
      </transition>
    </router-view>
    <AIFloatButton />
    <Footer />
  </div>
</template>

<script setup>
import { useUserStore } from '@/stores/user'
import NavHeader from '@/components/NavHeader.vue'
import AIFloatButton from '@/components/AIFloatButton.vue'
import Footer from '@/components/Footer.vue'

const userStore = useUserStore()
</script>

<style>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.3s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>