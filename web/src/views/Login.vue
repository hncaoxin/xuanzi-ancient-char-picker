<script setup>
import { ref, reactive, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAuth } from '../store'
import { api } from '../api'

const auth = useAuth()
const router = useRouter()

const mode = ref('login')
const err = ref('')
const loading = ref(false)
const showPw = ref(false)
const showMore = ref(false)
const meta = ref({ userTypes: ['书法专业从业者', '书法专业学生', '业余书法爱好者', '普通观众/无书法训练'], chars: 0, images: 0 })
api.get('/api/meta').then(r => { meta.value = r.data }).catch(() => {})

const form = reactive({
  name: '',
  nickname: '',
  password: '',
  age: '',
  user_type: '业余书法爱好者',
  study_years: '',
  level: '',
})

const ageGroup = computed(() => {
  const n = Number(form.age)
  if (!form.age || !Number.isFinite(n)) return ''
  if (n <= 12) return '少儿'
  if (n <= 17) return '青少年'
  if (n <= 25) return '青年'
  if (n <= 40) return '青壮年'
  if (n <= 59) return '中年'
  return '老年'
})

const statLine = computed(() => {
  const c = Number(meta.value.chars || 0)
  const i = Number(meta.value.images || 0)
  if (!c && !i) return ''
  return `${c.toLocaleString('zh-CN')} 个字 · ${i.toLocaleString('zh-CN')} 张真迹`
})

function switchMode(m) {
  mode.value = m
  err.value = ''
}

async function submit() {
  err.value = ''
  loading.value = true
  try {
    if (mode.value === 'login') {
      await auth.login(form.nickname.trim(), form.password)
    } else {
      if (!form.name.trim()) throw new Error('请填写姓名')
      if (!form.age) throw new Error('请填写年龄')
      await auth.register({
        ...form,
        name: form.name.trim(),
        nickname: form.nickname.trim(),
        age: Number(form.age),
      })
    }
    router.push('/')
  } catch (e) {
    err.value = e?.response?.data?.error || e.message || '操作失败'
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="auth-page">
    <section class="brand-panel">
      <div class="brand-inner">
        <div class="brand-top">
          <span class="seal">字</span>
          <span class="brand-kicker">古字真迹 · 审美调研</span>
        </div>

        <h1 class="brand-title">看真迹，<br />选你心中最美的写法。</h1>
        <p class="brand-desc">
          从历代碑帖与墨迹中，挑出你觉得“好看”的字。
          你的每一次选择，都会成为研究当代审美偏好的真实依据。
        </p>

        <ul class="brand-points">
          <li><b>按书体分组</b><span>行书、楷书、隶书、篆书、草书逐段对比</span></li>
          <li><b>选择自动保存</b><span>单击即记录，随时回来继续</span></li>
          <li><b>简繁可切换</b><span>同一字的不同写法并排查看</span></li>
        </ul>

        <div v-if="statLine" class="brand-stat">{{ statLine }}</div>
      </div>
      <div class="watermark" aria-hidden="true">書</div>
    </section>

    <section class="form-panel">
      <div class="form-card">
        <div class="form-head">
          <div class="form-head-top">
            <span class="seal small">字</span>
            <span class="muted small">古字真迹审美调研</span>
          </div>
          <h2>{{ mode === 'login' ? '欢迎回来' : '创建你的调研账号' }}</h2>
          <p class="muted">
            {{ mode === 'login' ? '用昵称和密码登录，继续上次的进度。' : '填写基础信息，用于按人群分群统计。' }}
          </p>
        </div>

        <div class="segmented" role="tablist" aria-label="登录或注册">
          <button type="button" role="tab" :aria-selected="mode === 'login'" :class="{ active: mode === 'login' }" @click="switchMode('login')">登录</button>
          <button type="button" role="tab" :aria-selected="mode === 'register'" :class="{ active: mode === 'register' }" @click="switchMode('register')">注册</button>
        </div>

        <form @submit.prevent="submit" novalidate>
          <!-- 登录 -->
          <template v-if="mode === 'login'">
            <div class="field">
              <label for="login-nickname">昵称</label>
              <input id="login-nickname" v-model="form.nickname" autocomplete="username" placeholder="注册时使用的昵称" />
            </div>
            <div class="field">
              <label for="login-password">密码</label>
              <div class="input-wrap">
                <input id="login-password" v-model="form.password" :type="showPw ? 'text' : 'password'" autocomplete="current-password" placeholder="至少 6 位" />
                <button type="button" class="pw-toggle" @click="showPw = !showPw">{{ showPw ? '隐藏' : '显示' }}</button>
              </div>
            </div>
          </template>

          <!-- 注册 -->
          <template v-else>
            <div class="grid-2">
              <div class="field">
                <label for="reg-name">姓名</label>
                <input id="reg-name" v-model="form.name" autocomplete="name" placeholder="用于统计，可脱敏导出" />
              </div>
              <div class="field">
                <label for="reg-nickname">昵称（登录名）</label>
                <input id="reg-nickname" v-model="form.nickname" autocomplete="username" placeholder="唯一，用于登录与展示" />
              </div>
              <div class="field">
                <label for="reg-password">密码</label>
                <div class="input-wrap">
                  <input id="reg-password" v-model="form.password" :type="showPw ? 'text' : 'password'" autocomplete="new-password" placeholder="至少 6 位" />
                  <button type="button" class="pw-toggle" @click="showPw = !showPw">{{ showPw ? '隐藏' : '显示' }}</button>
                </div>
              </div>
              <div class="field">
                <label for="reg-age">年龄</label>
                <div class="input-wrap">
                  <input id="reg-age" v-model="form.age" type="number" min="5" max="120" inputmode="numeric" placeholder="如 28" />
                  <span v-if="ageGroup" class="age-hint">{{ ageGroup }}</span>
                </div>
              </div>
            </div>

            <div class="field">
              <label>人群类型</label>
              <div class="chips" role="radiogroup" aria-label="人群类型">
                <button
                  v-for="t in meta.userTypes" :key="t" type="button" role="radio"
                  :aria-checked="form.user_type === t"
                  class="chip" :class="{ active: form.user_type === t }"
                  @click="form.user_type = t"
                >{{ t }}</button>
              </div>
            </div>

            <button type="button" class="more-toggle" @click="showMore = !showMore">
              {{ showMore ? '收起选填信息' : '填写更多信息（选填）' }}
              <span class="chev" :class="{ open: showMore }">⌄</span>
            </button>

            <div v-if="showMore" class="grid-2 more-fields">
              <div class="field">
                <label for="reg-years">书法学习年限</label>
                <select id="reg-years" v-model="form.study_years">
                  <option value="">不填</option>
                  <option>无系统学习</option>
                  <option>&lt;1 年</option>
                  <option>1-3 年</option>
                  <option>3-5 年</option>
                  <option>5-10 年</option>
                  <option>&gt;10 年</option>
                </select>
              </div>
              <div class="field">
                <label for="reg-level">水平自评 / 考级</label>
                <select id="reg-level" v-model="form.level">
                  <option value="">不填</option>
                  <option>无</option>
                  <option>初级（社考 1-3 级）</option>
                  <option>中级（4-6 级）</option>
                  <option>高级（7-10 级）</option>
                  <option>专业级</option>
                </select>
              </div>
            </div>
          </template>

          <div v-if="err" class="alert err" role="alert">{{ err }}</div>

          <button class="btn primary submit" type="submit" :disabled="loading">
            {{ loading ? '请稍候…' : (mode === 'login' ? '登录并开始选字' : '注册并开始选字') }}
          </button>

          <p class="fineprint">
            登录即表示同意参与审美调研；姓名与年龄仅用于分群统计，导出时可脱敏。
            图片受版权保护，禁止下载、复制或抓取，详见
            <RouterLink class="link" to="/terms" target="_blank" rel="noopener">《版权声明与使用条款》</RouterLink>。
            <template v-if="mode === 'register'">
              已有账号？<button type="button" class="link" @click="switchMode('login')">直接登录</button>
            </template>
          </p>
        </form>
      </div>
    </section>
  </div>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  background:
    radial-gradient(900px 420px at 8% 6%, #f0e4d0 0%, transparent 68%),
    linear-gradient(180deg, #f8f3ea 0%, #f2eadc 100%);
}

/* 左侧品牌 */
.brand-panel {
  position: relative; overflow: hidden;
  background: linear-gradient(155deg, #33261a 0%, #241a12 62%, #1d150f 100%);
  color: #f4ebdd;
  padding: clamp(28px, 5vw, 72px);
  display: flex; align-items: center;
}
.brand-inner { position: relative; z-index: 2; max-width: 560px; }
.brand-top { display: flex; align-items: center; gap: 14px; margin-bottom: clamp(36px, 8vh, 84px); }
.seal {
  width: 42px; height: 42px; border: 2px solid #c96a58; color: #f0b6a8;
  display: inline-flex; align-items: center; justify-content: center;
  font-family: "Noto Serif SC", "KaiTi", serif; font-weight: 700; font-size: 19px;
  border-radius: 8px; transform: rotate(-6deg); background: rgba(255, 248, 246, .05);
}
.seal.small { width: 32px; height: 32px; font-size: 15px; color: var(--brand); border-color: #d59a86; background: #fff6f2; }
.brand-kicker { font-size: 12px; letter-spacing: 4px; color: #c9b8a2; }
.brand-title {
  font-family: "Noto Serif SC", "STSong", serif;
  font-size: clamp(30px, 3.4vw, 50px); line-height: 1.35; letter-spacing: 2px;
  margin: 0 0 20px; color: #fdf6ec; font-weight: 700;
}
.brand-desc { color: #c6b5a0; font-size: 15px; line-height: 1.95; max-width: 460px; margin: 0 0 32px; }
.brand-points { list-style: none; margin: 0 0 36px; padding: 0; display: flex; flex-direction: column; gap: 16px; }
.brand-points li { display: flex; flex-direction: column; gap: 3px; padding-left: 16px; border-left: 2px solid rgba(201, 122, 82, .55); }
.brand-points b { font-family: "Noto Serif SC", "STSong", serif; font-size: 16px; color: #f6ddc6; letter-spacing: 1px; font-weight: 600; }
.brand-points span { color: #a99683; font-size: 13px; }
.brand-stat { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: #d8b795; border: 1px solid rgba(216, 183, 149, .35); border-radius: 999px; padding: 7px 14px; letter-spacing: .5px; }
.watermark {
  position: absolute; right: -3vw; bottom: -12vh; z-index: 1;
  font-family: "Noto Serif SC", "KaiTi", serif; font-size: min(52vw, 640px); line-height: 1;
  color: rgba(255, 240, 220, .045); pointer-events: none; user-select: none;
}

/* 右侧表单 */
.form-panel { display: flex; align-items: center; justify-content: center; padding: clamp(20px, 4vw, 56px); }
.form-card {
  width: 100%; max-width: 520px; background: rgba(255, 252, 246, .95);
  border: 1px solid var(--line); border-radius: 22px; padding: clamp(22px, 3vw, 34px);
  box-shadow: 0 24px 60px rgba(58, 38, 20, .12);
}
.form-head-top { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
.form-head h2 { font-family: "Noto Serif SC", "STSong", serif; font-size: 26px; color: #33241a; margin: 0 0 8px; letter-spacing: 1px; }
.form-head p { margin: 0 0 20px; font-size: 13.5px; }
.small { font-size: 12px; }

.segmented { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; background: #f1e8db; border: 1px solid #e6d9c8; border-radius: 12px; padding: 4px; margin-bottom: 20px; }
.segmented button { border: 0; background: transparent; padding: 9px 0; border-radius: 9px; font-size: 14px; color: #7a6553; cursor: pointer; transition: .15s; }
.segmented button:hover { color: #4a3320; }
.segmented button.active { background: #fffdf8; color: #3a2416; font-weight: 600; box-shadow: 0 2px 8px rgba(90, 60, 30, .12); }

.field { margin-bottom: 16px; }
.field label { display: block; font-size: 13px; color: #6a5a4a; margin-bottom: 6px; }
.field input, .field select {
  width: 100%; padding: 11px 13px; border: 1px solid #ddd0be; border-radius: 11px;
  background: #fffdf9; font-size: 14px; color: #33241a; transition: border-color .15s, box-shadow .15s;
}
.field input:focus, .field select:focus { outline: none; border-color: #b06a45; box-shadow: 0 0 0 3px rgba(176, 106, 69, .15); }
.field input::placeholder { color: #b3a590; }
.input-wrap { position: relative; }
.input-wrap input { padding-right: 64px; }
.pw-toggle {
  position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
  border: 0; background: transparent; color: #8a6a4a; font-size: 12px; padding: 6px 8px; cursor: pointer; border-radius: 7px;
}
.pw-toggle:hover { background: #f3ece1; }
.age-hint {
  position: absolute; right: 8px; top: 50%; transform: translateY(-50%);
  font-size: 11.5px; color: #8a5a2a; background: #f3e6d6; border: 1px solid #e3cdb3;
  border-radius: 999px; padding: 3px 9px; pointer-events: none;
}
.input-wrap input[type="number"] { padding-right: 76px; }

.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
.more-fields { margin-top: 4px; }

.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip {
  border: 1px solid #e0d2c0; background: #fffdf9; color: #6a5642;
  padding: 8px 13px; border-radius: 999px; font-size: 13px; cursor: pointer; transition: .15s;
}
.chip:hover { border-color: #cfa784; background: #fff7ee; }
.chip.active { background: #7a3f22; border-color: #7a3f22; color: #fff6ec; box-shadow: 0 3px 10px rgba(122, 63, 34, .22); }

.more-toggle {
  display: flex; align-items: center; gap: 6px; border: 0; background: transparent;
  color: #8a6a4a; font-size: 13px; padding: 4px 0; margin: 2px 0 10px; cursor: pointer;
}
.more-toggle:hover { color: #7a3f22; }
.chev { display: inline-block; transition: transform .18s; }
.chev.open { transform: rotate(180deg); }

.alert { border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 12px; }
.alert.err { background: #fbeeec; border: 1px solid #eccfc9; color: #8d3527; }

.submit { width: 100%; padding: 13px 18px; border-radius: 12px; font-size: 15px; margin-top: 6px; }
.btn.primary { background: linear-gradient(180deg, #8a4a2a, #6f371c); border-color: #6f371c; }
.btn.primary:hover { background: linear-gradient(180deg, #7a3f22, #5d2f18); }
.btn.primary:disabled { opacity: .65; cursor: not-allowed; }

.fineprint { color: #9a8a78; font-size: 12px; line-height: 1.75; margin: 14px 0 0; }
.link { border: 0; background: transparent; color: #7a3f22; font-size: 12px; cursor: pointer; text-decoration: underline; padding: 0; }
.link:hover { color: #5d2f18; }

@media (max-width: 960px) {
  .auth-page { grid-template-columns: 1fr; }
  .brand-panel { padding: 30px 24px 26px; align-items: flex-start; }
  .brand-top { margin-bottom: 22px; }
  .brand-title { font-size: 26px; margin-bottom: 12px; }
  .brand-desc { font-size: 13.5px; margin-bottom: 18px; }
  .brand-points { display: none; }
  .brand-stat { margin-top: 2px; }
  .watermark { font-size: 70vw; right: -10vw; bottom: -6vh; }
  .form-panel { padding: 18px 16px 40px; }
  .form-card { border-radius: 18px; }
}
@media (max-width: 560px) {
  .grid-2 { grid-template-columns: 1fr; }
}
</style>
