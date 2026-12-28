import { createRouter, createWebHistory } from 'vue-router'
import { useAuth } from './store'

const Login = () => import('./views/Login.vue')
const Pick = () => import('./views/Pick.vue')
const Admin = () => import('./views/Admin.vue')
const Terms = () => import('./views/Terms.vue')

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: Login },
    { path: '/', component: Pick, meta: { auth: true } },
    { path: '/admin', alias: '/admin-app', component: Admin },
    { path: '/terms', component: Terms },
  ]
})

router.beforeEach(async (to) => {
  const auth = useAuth()
  if (!auth.ready) await auth.fetchMe()
  if (to.meta.auth && !auth.user) return '/login'
  if (to.path === '/login' && auth.user) return '/'
})
export default router
