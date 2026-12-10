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
  get equipmentTable() { return required('EQUIPMENT_TABLE'); },
  get requestsTable() { return required('REQUESTS_TABLE'); },
  get responsesTable() { return required('RESPONSES_TABLE'); },
  /** The private observations bucket (docs/design/request-responses.md §8). */
  get observationsBucket() { return required('OBSERVATIONS_BUCKET'); },
  /** The frame-analysis state machine (docs/design/frame-analysis.md §6); empty until the analysis stack exists. */
  get analysisStateMachineArn() { return process.env.ANALYSIS_STATE_MACHINE_ARN ?? ''; },
  get researcherNoticeVersion() { return required('RESEARCHER_NOTICE_VERSION'); },
  get inboxTable() { return required('INBOX_TABLE'); },
  get costsTable() { return required('COSTS_TABLE'); },
  /** Operations address for new-message notifications; empty: none are sent (contact-inbox.md §4). */
  get inboxNotifyAddress() { return process.env.INBOX_NOTIFY_ADDRESS ?? ''; },
  /** Reply-To of acknowledgements and replies; empty: replies are refused (§2 decision 3). */
  get inboxReplyTo() { return process.env.INBOX_REPLY_TO ?? ''; },
  /** `owner/name` of the public GitHub repository issue links must point to (§2 decision 2). */
  get inboxIssueRepository() { return required('INBOX_ISSUE_REPOSITORY'); },
  get sessionDays() { return Number(process.env.SESSION_DAYS ?? '30'); },
  /**
   * Where to read the user pool's JWKS from instead of the address aws-jwt-verify
   * derives from the pool. Never set in AWS; set only by local-infra, whose Cognito
   * emulator serves the keys over http (docs/design/local-infra.md §2.2, §3).
   */
  get cognitoJwksUri() { return process.env.COGNITO_JWKS_URI || undefined; },
};
