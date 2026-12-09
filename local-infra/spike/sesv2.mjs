// SPDX-License-Identifier: Apache-2.0
// SES v2: sendEmail() in api/src/lib/researcher-email.ts (configuration set),
// setSubscription() in api/src/handlers/profile.ts (UpdateContact, falling back
// to CreateContact on NotFoundException), and DeleteContact in lib/erasure.ts.
// Then reads the captured mail back from the emulator.
import { RUN_ID, Partly, assert, check, client, localFetch, sdk, summary } from './lib.mjs';

const {
  SESv2Client, CreateConfigurationSetCommand, CreateContactListCommand, CreateEmailIdentityCommand,
  CreateContactCommand, DeleteContactCommand, GetContactCommand, SendEmailCommand, UpdateContactCommand,
} = sdk('@aws-sdk/client-sesv2');
const ses = client(SESv2Client);

const domain = 'observatorygrid.test';
const from = `no-reply@${domain}`;
const configurationSet = `observatorygrid-${RUN_ID}`;
const contactList = `observatorygrid-${RUN_ID}`;
const topic = 'updates';
const to = `user-${RUN_ID}@${domain}`;
const subject = `Your researcher application was approved ${RUN_ID}`;

await check('CreateEmailIdentity', 'seed: domain identity', async () => {
  await ses.send(new CreateEmailIdentityCommand({ EmailIdentity: domain }));
});
await check('CreateConfigurationSet', 'seed: TLS REQUIRE, suppression', async () => {
  await ses.send(new CreateConfigurationSetCommand({
    ConfigurationSetName: configurationSet,
    DeliveryOptions: { TlsPolicy: 'REQUIRE' },
    SendingOptions: { SendingEnabled: true },
    SuppressionOptions: { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] },
  }));
});
await check('CreateContactList', 'seed: topic updates, default OPT_OUT', async () => {
  await ses.send(new CreateContactListCommand({
    ContactListName: contactList,
    Topics: [{ TopicName: topic, DisplayName: 'ObservatoryGrid updates', Description: 'News', DefaultSubscriptionStatus: 'OPT_OUT' }],
  }));
});

await check('SendEmail', 'Simple content, UTF-8, ConfigurationSetName', async () => {
  const out = await ses.send(new SendEmailCommand({
    FromEmailAddress: from,
    Destination: { ToAddresses: [to] },
    ConfigurationSetName: configurationSet,
    Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: 'Hello,\n\nApproved. ✓\n', Charset: 'UTF-8' } } } },
  }));
  assert(out.MessageId, 'no MessageId');
});
await check('SendEmail', 'unknown configuration set is refused', async () => {
  try {
    await ses.send(new SendEmailCommand({
      FromEmailAddress: from, Destination: { ToAddresses: [to] }, ConfigurationSetName: `missing-${RUN_ID}`,
      Content: { Simple: { Subject: { Data: 's' }, Body: { Text: { Data: 'b' } } } },
    }));
  } catch (err) {
    return err.name;
  }
  throw new Partly('accepted; AWS refuses an unknown configuration set (NotFoundException)');
});

await check('captured mail', 'read back through the emulator (GET /moto-api/data.json)', async () => {
  const base = process.env.SPIKE_MOTO_URL;
  const res = await localFetch(`${base}/moto-api/data.json`);
  assert(res.ok, `HTTP ${res.status}`);
  const text = await res.text();
  assert(text.includes(subject), 'sent message not found in moto-api data');
  const data = JSON.parse(text);
  const sent = Object.entries(data.ses ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.length : typeof v}`);
  return `in data.json under ses (${sent.join(', ')})`;
});

const prefs = (optIn) => [{ TopicName: topic, SubscriptionStatus: optIn ? 'OPT_IN' : 'OPT_OUT' }];
await check('UpdateContact', 'missing contact → NotFoundException (the opt-in fallback path)', async () => {
  try {
    await ses.send(new UpdateContactCommand({ ContactListName: contactList, EmailAddress: to, TopicPreferences: prefs(true), UnsubscribeAll: false }));
  } catch (err) {
    assert(err.name === 'NotFoundException', `${err.name}: ${err.message}`);
    return;
  }
  throw new Partly('no NotFoundException for a missing contact');
});
/** The stored topic preference, read through the emulator's state dump (GetContact is not used by the API). */
async function storedPreference() {
  const data = await (await localFetch(`${process.env.SPIKE_MOTO_URL}/moto-api/data.json`)).json();
  const contacts = Object.values(data.ses?.Contact ?? data.sesv2?.Contact ?? {}).flat();
  const text = JSON.stringify(contacts.length ? contacts : data);
  const i = text.indexOf(to);
  if (i < 0) return 'absent';
  const m = text.slice(i).match(/"(OPT_IN|OPT_OUT)"/);
  return m?.[1] ?? 'unknown';
}
await check('CreateContact', 'TopicPreferences OPT_IN, UnsubscribeAll false', async () => {
  await ses.send(new CreateContactCommand({ ContactListName: contactList, EmailAddress: to, TopicPreferences: prefs(true), UnsubscribeAll: false }));
  const stored = await storedPreference();
  assert(stored === 'OPT_IN', `stored preference: ${stored}`);
});
await check('UpdateContact', 'existing contact → OPT_OUT', async () => {
  await ses.send(new UpdateContactCommand({ ContactListName: contactList, EmailAddress: to, TopicPreferences: prefs(false), UnsubscribeAll: false }));
  const stored = await storedPreference();
  assert(stored === 'OPT_OUT', `stored preference: ${stored}`);
});
await check('GetContact', 'diagnostic: read the contact back (not used by the API)', async () => {
  const got = await ses.send(new GetContactCommand({ ContactListName: contactList, EmailAddress: to }));
  assert(got.TopicPreferences?.[0]?.SubscriptionStatus === 'OPT_OUT', JSON.stringify(got.TopicPreferences));
});
await check('DeleteContact', 'then GetContact → NotFoundException', async () => {
  await ses.send(new DeleteContactCommand({ ContactListName: contactList, EmailAddress: to }));
  try {
    await ses.send(new GetContactCommand({ ContactListName: contactList, EmailAddress: to }));
  } catch (err) {
    assert(err.name === 'NotFoundException', err.name);
    return;
  }
  throw new Error('contact still there');
});
summary();
