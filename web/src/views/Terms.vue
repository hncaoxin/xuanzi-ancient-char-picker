<script setup>
import { RouterLink } from 'vue-router'
const updated = '2026-12-13'
</script>

<template>
  <div class="legal">
    <main class="sheet">
      <header class="head">
        <p class="kicker">古字真迹审美调研平台</p>
        <h1>版权声明与使用条款</h1>
        <p class="meta">生效日期：{{ updated }} ｜ 适用于本站全部图片、元数据与接口</p>
      </header>

      <section>
        <h2>一、素材与权利归属</h2>
        <p>
          本站展示的古字真迹图片、字帖图像及其配套元数据（书体、作者、朝代、出处等），来源于公开书法资料与自建整理成果。
          本站对<strong>数据库汇编、整理成果、平台代码与界面</strong>享有权利，并已按《著作权法》采取技术保护措施。
          页面水印、签名链接与访问审计共同构成可追溯标识，任何剥离、篡改、绕过上述标识的行为均不被允许。
        </p>
      </section>

      <section>
        <h2>二、允许的使用方式</h2>
        <ul>
          <li>在登录后的调研界面内浏览、比较、选择图片，用于完成审美调研任务；</li>
          <li>在学术写作中<strong>引用</strong>调研统计结论与聚合数据（不含原图本身）；</li>
          <li>经书面授权后，按授权范围使用指定图片。</li>
        </ul>
      </section>

      <section>
        <h2>三、明确禁止的行为</h2>
        <ul>
          <li>下载、另存、截图后转存、复制本站图片到任何其他介质或平台；</li>
          <li>使用脚本、爬虫、无头浏览器、批量请求工具获取图片或元数据；</li>
          <li>绕过或破解登录鉴权、签名链接、频率限制、水印等技术措施；</li>
          <li>将图片用于二次分发、商业使用、素材库、印刷出版或模型训练；</li>
          <li>以镜像站、代理站、聚合站等方式实质性替代本站服务。</li>
        </ul>
        <p class="warn">
          本站对图片接口实施鉴权、短时签名、会话绑定与访问频次风控；异常访问将被限制并记录审计日志。
          对规避技术措施、批量抓取或再分发行为，本站将依据《著作权法》《反不正当竞争法》追究责任。
        </p>
      </section>

      <section>
        <h2>四、账号与数据</h2>
        <p>
          姓名与年龄仅用于人群分群统计，导出时可脱敏；密码以不可逆哈希存储。
          账号仅限本人使用，不得共享登录凭证以规避访问控制。
        </p>
      </section>

      <section>
        <h2>五、侵权投诉</h2>
        <p>
          若您认为本站内容侵犯了您的合法权益，请提供权属证明、侵权链接与联系方式，发送至
          <span class="mail">（部署方填写投诉邮箱）</span>，我们将在核实后 3 个工作日内处理。
        </p>
      </section>

      <section>
        <h2>六、条款变更</h2>
        <p>本条款可能随平台功能调整而更新，更新后在站内公示即生效；继续使用即视为接受更新后的条款。</p>
      </section>

      <footer class="foot">
        <RouterLink to="/" class="back">返回调研首页</RouterLink>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.legal {
  min-height: 100vh;
  padding: 48px 20px 72px;
  background: #f6f1e8;
  color: #2f2a24;
  font-family: 'Noto Sans SC', system-ui, -apple-system, 'Segoe UI', sans-serif;
}
.sheet {
  max-width: 720px;
  margin: 0 auto;
  padding: 40px 36px 32px;
  background: #fffdf8;
  border: 1px solid #e6ddcd;
  border-radius: 16px;
  box-shadow: 0 12px 28px rgba(70, 54, 32, .07);
}
.head { padding-bottom: 18px; border-bottom: 1px solid #eee3d1; margin-bottom: 26px; }
.kicker { margin: 0 0 9px; font-size: 12px; letter-spacing: .14em; color: #9a7b52; text-transform: uppercase; }
h1 { margin: 0 0 10px; font-family: 'Noto Serif SC', serif; font-size: 26px; font-weight: 600; letter-spacing: .02em; }
.meta { margin: 0; font-size: 12.5px; color: #8b8073; }
section { margin-bottom: 24px; }
h2 { margin: 0 0 9px; font-size: 15px; font-weight: 600; color: #6b4c2a; }
p, li { font-size: 13.5px; line-height: 1.85; color: #4a423a; }
p { margin: 0 0 8px; }
ul { margin: 0 0 8px; padding-left: 20px; }
li { margin-bottom: 3px; }
strong { color: #2f2a24; font-weight: 600; }
.warn {
  margin-top: 12px;
  padding: 11px 14px;
  border-left: 3px solid #b5763f;
  background: #fbf3e6;
  border-radius: 0 8px 8px 0;
  font-size: 12.8px;
  color: #6a4a28;
}
.mail { color: #8b8073; }
.foot { margin-top: 30px; padding-top: 16px; border-top: 1px solid #eee3d1; }
.back { font-size: 13px; color: #7a3f22; text-decoration: none; }
.back:hover { text-decoration: underline; }
@media (max-width: 560px) {
  .legal { padding: 20px 12px 48px; }
  .sheet { padding: 26px 20px 22px; border-radius: 12px; }
  h1 { font-size: 21px; }
}
</style>
