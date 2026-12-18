const fs = require('node:fs');
const path = require('node:path');

const {
  BUILD_PROFILE: envKey,
  BUILD_PROFILE_NAME: envName,
  API_BASE_URL,
} = process.env;

const ROOT_CONFIG = 'env-config.json';
const previous = JSON.parse(fs.readFileSync(ROOT_CONFIG, 'utf8'));

// local 环境沿用 env-config.json 里已有的 domain，不做校验
const domain = envKey === 'local' ? previous.domain : (API_BASE_URL || '').trim();

if (envKey !== 'local') {
  if (!domain) {
    throw new Error(
      `[configure-build] ${envKey} 环境的 API_BASE_URL 为空。` +
      `请到仓库 Settings → Secrets and variables → Actions → Variables ` +
      `确认已配置 HW_TOOL_TEST_API_URL（prod 环境请检查 yml 里的 domain 写死值）。`
    );
  }
  if (!/^https:\/\/[^/]+\/administration\/?$/i.test(domain)) {
    throw new Error(
      `[configure-build] ${envKey} 环境的 API_BASE_URL 格式不合法。\n` +
      `  当前值: ${domain}\n` +
      `  要求  : https://域名/administration （结尾斜杠可有可无，域名中间不能再带路径）`
    );
  }
}

const payload = { ...previous, envKey, envName, domain };

// 1) 构建期配置写到 dist，不动仓库根目录的源文件
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync(path.join('dist', 'env-config.json'), JSON.stringify(payload, null, 2));

// 2) 本地开发时仍写回根目录，方便 npm run dev 直接读
if (envKey === 'local' || !process.env.GITHUB_ACTIONS) {
  fs.writeFileSync(ROOT_CONFIG, JSON.stringify(payload, null, 2));
}

console.log(`[configure-build] 环境=${envKey} (${envName || '-'}) domain=${domain || '(沿用本地配置)'}`);
