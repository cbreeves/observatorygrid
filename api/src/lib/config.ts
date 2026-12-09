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
  get authTable() { return required('AUTH_TABLE'); },
  get profileTable() { return required('PROFILE_TABLE'); },
  get authzTable() { return required('AUTHZ_TABLE'); },
  get apiId() { return required('API_ID'); },
  get usageTable() { return required('USAGE_TABLE'); },
  get dataKeyId() { return required('DATA_KEY_ID'); },
  get jweKeyId() { return required('JWE_KEY_ID'); },
  get contactList() { return required('CONTACT_LIST'); },
  get contactTopic() { return required('CONTACT_TOPIC'); },
  get emailFrom() { return required('EMAIL_FROM'); },
  get emailConfigurationSet() { return required('EMAIL_CONFIGURATION_SET'); },
  get applicationsTable() { return required('APPLICATIONS_TABLE'); },
  get researcherNoticeVersion() { return required('RESEARCHER_NOTICE_VERSION'); },
  get sessionDays() { return Number(process.env.SESSION_DAYS ?? '30'); },
};
