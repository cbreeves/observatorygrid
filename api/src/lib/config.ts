// Environment set by infrastructure/api.yaml. Read once at cold start.
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  get region() { return required('AWS_REGION'); },
  get siteOrigin() { return required('SITE_ORIGIN'); },
  get userPoolId() { return required('USER_POOL_ID'); },
  get clientId() { return required('USER_POOL_CLIENT_ID'); },
  get clientSecretArn() { return required('USER_POOL_CLIENT_SECRET_ARN'); },
  get cognitoDomain() { return required('COGNITO_DOMAIN'); },
  get enabledProviders() {
    return (process.env.ENABLED_PROVIDERS ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  },
  get authTable() { return required('AUTH_TABLE'); },
  get profileTable() { return required('PROFILE_TABLE'); },
  get dataKeyId() { return required('DATA_KEY_ID'); },
  get jweKeyId() { return required('JWE_KEY_ID'); },
  get contactList() { return required('CONTACT_LIST'); },
  get contactTopic() { return required('CONTACT_TOPIC'); },
  get sessionDays() { return Number(process.env.SESSION_DAYS ?? '30'); },
};
