const fs = require('node:fs');
const { testBackendDomain } = require('../device-access');

const { BUILD_PROFILE: envKey, BUILD_PROFILE_NAME: envName, API_BASE_URL } = process.env;
const previous = JSON.parse(fs.readFileSync('env-config.json', 'utf8'));
let domain = envKey === 'local' ? previous.domain : API_BASE_URL?.trim();
if (envKey === 'test' && !domain) domain = testBackendDomain;

const defaultTest = envKey === 'test' && domain?.replace(/\/$/, '') === testBackendDomain;
if (envKey !== 'local' && !defaultTest && !/^https:\/\/[^/]+\/devicescan\/?$/i.test(domain || '')) {
    throw new Error('The environment needs an HTTPS /devicescan URL or the configured HTTP test gateway');
}
fs.writeFileSync('env-config.json', JSON.stringify({ ...previous, envKey, envName, domain }, null, 2));
