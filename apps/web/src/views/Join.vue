<template><div class="card" style="margin:40px auto;max-width:360px">{{ msg }}</div></template>
<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../lib/api.js'
const props = defineProps({ token: String })
const router = useRouter()
const msg = ref('Opening the shared board…')
onMounted(async () => {
  try {
    const r = await api(`/share/${props.token}/join`, { method: 'POST' })
    router.replace(`/b/${r.board_id}`)
  } catch (e) { msg.value = 'This share link is not valid any more.' }
})
</script>
