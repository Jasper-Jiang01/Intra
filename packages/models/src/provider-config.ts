export const DEEPSEEK_URL = 'https://api.deepseek.com';
export const DEEPSEEK_FLASH = 'deepseek-flash';

export function isDeepSeekEndpoint(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).origin === DEEPSEEK_URL;
  } catch {
    return false;
  }
}

// Keep the built-in Flash preset compatible with non-thinking tool histories.
// Third-party gateways and user-selected reasoning models keep their own defaults.
export function chatProviderOptions(baseUrl: string, modelId: string) {
  return isDeepSeekEndpoint(baseUrl) && modelId === DEEPSEEK_FLASH
    ? { thinking: { type: 'disabled' } }
    : {};
}

export function modelKeyIssue(baseUrl: string, apiKey: string): string | undefined {
  if (/\*{2,}|•{2,}|…/.test(apiKey)) {
    return 'API Key 已被打码，请在服务商平台创建新密钥并复制完整值。';
  }
  if (isDeepSeekEndpoint(baseUrl) && !/^sk-[!-~]+$/.test(apiKey)) {
    return 'DeepSeek API Key 格式不正确。请在官方开放平台创建密钥，在模型设置中粘贴以 sk- 开头的完整值。';
  }
}

// Provider error bodies can echo credentials, prompts or page content.
export function modelHttpError(status: number): string {
  if (status === 401 || status === 403) {
    return `API Key 无效或无权访问 (HTTP ${status})，请在模型设置中检查密钥和权限。`;
  }
  if (status === 402) return '模型账户余额不足 (HTTP 402)，请检查服务商账户余额。';
  if (status === 404) return '接口地址或 Model ID 不存在 (HTTP 404)，请检查模型设置。';
  if (status === 429) return '模型请求达到速率或额度上限 (HTTP 429)，请稍后重试。';
  if (status === 400 || status === 422) {
    return `模型请求参数不兼容 (HTTP ${status})，请检查 Model ID 和接口格式。`;
  }
  return `模型请求失败 (HTTP ${status})，请稍后重试。`;
}
