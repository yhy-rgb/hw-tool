const fs = require('node:fs');

const { BUILD_PROFILE: envKey, BUILD_PROFILE_NAME: envName, API_BASE_URL } = process.env;
const previous = JSON.parse(fs.readFileSync('env-config.json', 'utf8'));
const domain = envKey === 'local' ? previous.domain : API_BASE_URL;

if (envKey !== 'local' && !/^https:\/\/[^/]+\/administration\/?$/i.test(domain || '')) {
    throw new Error('Set HW_TOOL_TEST_API_URL to a valid HTTPS administration URL');
}
fs.writeFileSync('env-config.json', JSON.stringify({ ...previous, envKey, envName, domain }, null, 2));
