import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Login from './views/Login.vue'
import Home from './views/Home.vue'
import Board from './views/Board.vue'
import Join from './views/Join.vue'
import { auth } from './lib/api.js'
import './style.css'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: Login, meta: { guest: true } },
    { path: '/', component: Home },
    { path: '/b/:id', component: Board, props: true },
    { path: '/join/:token', component: Join, props: true },
  ],
})
router.beforeEach(to => {
  if (!to.meta.guest && !auth.token) return { path: '/login', query: { next: to.fullPath } }
})

createApp(App).use(router).mount('#app')
