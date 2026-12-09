import { Link } from 'react-router';
import { usePageTitle } from '../usePageTitle';
import { LEGAL } from './details';
import { OBSERVER_VISIBLE_FIELDS, RESEARCHER_NOTICE, REVIEWER_ONLY_FIELDS, isDraftVersion } from './researcherNotice';

export default function ResearcherPrivacy({ version = RESEARCHER_NOTICE.version }: { version?: string }) {
  usePageTitle('Researcher Privacy Notice');
  const draft = isDraftVersion(version);
  return (
    <article className="page legal">
      <h1>Researcher Privacy Notice</h1>
      {draft && (
        <p role="note" className="banner">
          <strong>Draft, not yet in effect.</strong> This notice is awaiting approval and may change.
        </p>
      )}
      <p className="muted">Version {version}</p>

      <h2 id="who">Who this applies to</h2>
      <p>
        This notice applies to people who apply for, or hold, researcher status on ObservatoryGrid. It adds to the
        general <Link to="/privacy">Privacy Policy</Link> and does not replace it.
      </p>

      <h2 id="collect">What we collect</h2>
      <p>
        The answers on the researcher application form, the version of this notice you accepted and when, our review
        decisions, and any messages we send you about them. Your name and account email come from your profile.
      </p>

      <h2 id="who-sees">Who sees what</h2>
      <p>
        <strong>Reviewers</strong> (ObservatoryGrid staff with review rights) see the whole application, including
        the reviewers-only fields and its history.
      </p>
      <p>
        <strong>Observers</strong> are signed-in ObservatoryGrid users who offer telescope time. Once you are
        approved, you publish observation requests, and each request is matched to observers by their equipment
        profiles. You do not choose or contact observers directly. An observer sees the fields below only while
        viewing a request of yours that <strong>they</strong> were matched to, for example in a pop-up on that
        request:
      </p>
      <ul aria-label="Fields shown to observers">
        {OBSERVER_VISIBLE_FIELDS.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <p>These fields are seen by reviewers only, never by observers:</p>
      <ul aria-label="Fields shown to reviewers only">
        {REVIEWER_ONLY_FIELDS.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <p>
        <strong>There is no directory or search of researchers.</strong> Your details are never listed, never public,
        and never shown to signed-out visitors or search engines. Your account email is not shown to observers.
      </p>

      <h2 id="why">Why we use it</h2>
      <p>
        To decide whether to approve you, to let observers matched to your requests decide whether to share their
        telescope time with you,
        and to keep a record of our decisions.
      </p>

      <h2 id="retention">How long we keep it</h2>
      <p>
        While your account exists. Deleting your account deletes your applications and removes your details from
        observers&rsquo; view immediately; backups age out within 30 days, as described in the Privacy Policy.
      </p>

      <h2 id="stopping">Stopping</h2>
      <p>
        You can stop being shown to observers at any time by giving up researcher status, which for now you do by
        emailing {LEGAL.contactEmail}, or by deleting your account.
      </p>

      <h2 id="changes">Changes</h2>
      <p>
        We will announce a new version of this notice. Researchers must accept it to keep researcher status active.
        Each application records which version was accepted.
      </p>

      <h2 id="rights">Your rights and contact</h2>
      <p>
        Your rights are those described in the <Link to="/privacy#your-rights">Privacy Policy</Link>. Questions and
        requests: {LEGAL.contactEmail}.
      </p>
    </article>
  );
}
