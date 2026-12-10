import { Link } from 'react-router';
import { usePageTitle } from '../usePageTitle';
import { LEGAL, effectiveDate } from './details';
import { isDraftVersion, RESEARCHER_NOTICE } from './researcherNotice';

// The researcher row appears only once the Researcher Privacy Notice is approved (T-023):
// a draft notice is not in effect, so the policy must not point to it.
const researcherNoticeInEffect = !isDraftVersion(RESEARCHER_NOTICE.version);

export default function Privacy() {
  usePageTitle('Privacy Policy');
  return (
    <article className="page legal">
      <h1>Privacy Policy</h1>
      <p className="muted">Effective {effectiveDate}</p>

      <p>
        This policy explains what ObservatoryGrid collects, why, and the choices you have. ObservatoryGrid collects
        only what it needs to run your account, does not sell personal information, and does not use advertising
        or analytics trackers.
      </p>

      <h2 id="what-we-collect">What we collect</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Information</th><th>Source</th><th>Purpose</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>Email address</td>
              <td>You, or your sign-in provider</td>
              <td>Your account identity, sign-in, verification codes, password resets, and updates if you opt in</td>
            </tr>
            <tr>
              <td>First and last name</td>
              <td>You, or your sign-in provider</td>
              <td>Shown on your profile and to people you deal with on ObservatoryGrid</td>
            </tr>
            <tr>
              <td>Password</td>
              <td>You</td>
              <td>Sign-in. It is held only by our authentication service (Amazon Cognito); we never see or store it.</td>
            </tr>
            <tr>
              <td>Sign-in method and two-factor setting</td>
              <td>Your account</td>
              <td>Showing the right security options on your profile</td>
            </tr>
            <tr>
              <td>Email preference, with when you set it and the wording you agreed to</td>
              <td>You</td>
              <td>Sending updates only if you opted in, and keeping a record of your consent</td>
            </tr>
            <tr>
              <td>IP address and request details</td>
              <td>Your browser</td>
              <td>Security, abuse prevention, and troubleshooting, kept in logs for 30 days</td>
            </tr>
            <tr>
              <td>
                <strong>Equipment and observing sites</strong>, if you add them
              </td>
              <td>You</td>
              <td>
                Your equipment list, imaging trains, and observing sites, including their exact location. Used to
                show you your setup&rsquo;s capabilities and, when research requests arrive, to match you with
                requests your equipment and sky suit. Only you can see them; site locations are stored encrypted.
                Deleted with your account.
              </td>
            </tr>
            <tr>
              <td>
                <strong>Request commitments</strong>, if you commit to a researcher&rsquo;s request
              </td>
              <td>You</td>
              <td>
                The researcher who published it sees your display name, the capability summary of the equipment you
                chose (for example focal length, image scale and filters), and your site&rsquo;s location rounded to
                about 1&deg; (roughly 100 km). Your exact location and your equipment list are never shared.
                Withdrawing a commitment removes it from their view; deleting your account removes all your
                commitments.
              </td>
            </tr>
            <tr>
              <td>
                <strong>Responses to science requests</strong>, if you submit them
              </td>
              <td>You</td>
              <td>
                Your files, their names and sizes, details read from their headers (date, exposure, filter and frame
                type; for location and observer name we only note whether they are present), your notes and comments,
                and a record of the license you accepted. We also measure your frames (for example star sharpness,
                signal-to-noise and where the telescope pointed) and show the results with your response. The
                researcher who published the request sees all of these and can obtain copies of your files; note that{' '}
                <strong>file headers may contain your exact site location and name</strong>, which we don&rsquo;t
                remove. Files are kept for one year after the request closes. If you delete your account, files you
                submitted stay available to the researcher under the license you granted, with your name removed from
                our records of them; responses you hadn&rsquo;t submitted are deleted.
              </td>
            </tr>
            <tr>
              <td>
                <strong>Messages you send us</strong>, through the contact form
              </td>
              <td>You</td>
              <td>
                Your message, topic, the email address you give (and your account, if you&rsquo;re signed in), and
                technical details only if you choose to include them. Used to answer you and improve the service.
                Admins read them; we may publish a description of a problem as a public GitHub issue, without your
                name, email or account. Closed messages are deleted after one year; deleting your account deletes the
                messages sent while signed in. To prevent abuse we briefly keep a one-way code derived from your IP
                address (deleted within 48 hours), never the address itself.
              </td>
            </tr>
            {researcherNoticeInEffect && (
              <tr>
                <td>Researcher application, if you apply to become a researcher</td>
                <td>You</td>
                <td>
                  Covered by the <Link to="/privacy/researchers">Researcher Privacy Notice</Link>, which explains
                  what is collected and who can see it
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p>
        <strong>Usage counts.</strong> To see how ObservatoryGrid is used, we count page views and feature use in total,
        for example how many times a page was viewed each day, and which other websites people arrived from (the
        site&rsquo;s name only). These counts contain no cookies, identifiers, IP addresses, or anything else that links
        them to you or to your other visits, and they are not shared with anyone.
      </p>
      <p>
        If you sign in with Google, Facebook, or Apple, we receive only your email address and name from them. We do
        not receive your contacts, posts, or other account data, and we do not post on your behalf. Facebook&rsquo;s
        consent screen mentions your profile picture because it is part of Facebook&rsquo;s basic permission;
        ObservatoryGrid does not request or store it. If you use Apple&rsquo;s Hide My Email, we receive a relay
        address instead of your real one.
      </p>

      <h2 id="cookies">Cookies</h2>
      <p>
        We use one cookie to keep you signed in, and a second, short-lived cookie (ten minutes) while you sign in
        with Google, Facebook, or Apple. Both are strictly necessary, cannot be read by page scripts, and are sent
        only to ObservatoryGrid. We use no analytics, advertising, or tracking cookies.
      </p>

      <h2 id="email">Email</h2>
      <p>
        Account emails, such as verification codes and password resets, are sent whenever you need them. Updates
        and news are sent only if you opt in on your <Link to="/profile">profile</Link>, and you can opt out there
        or from any update email at any time.
      </p>

      <h2 id="sharing">Who we share it with</h2>
      <p>We do not sell or rent personal information, or share it for advertising. We share it only:</p>
      <ul>
        <li>
          with <strong>Amazon Web Services</strong>, which hosts ObservatoryGrid, stores its data, and sends its
          email in the United States, under its data processing terms;
        </li>
        <li>
          with the <strong>researcher who published a request</strong> you respond to, as described under
          &ldquo;Responses to science requests&rdquo; above;
        </li>
        <li>
          with <strong>Google, Meta (Facebook), or Apple</strong>, only if you choose to sign in with them, as part
          of that sign-in; and
        </li>
        <li>when the law requires it, or to protect the rights and safety of our users or others.</li>
      </ul>

      <h2 id="security">Security</h2>
      <p>
        Data is encrypted in transit and at rest. Session credentials are short-lived and kept out of reach of page
        scripts, and you can add two-factor authentication to a password account. No system is perfectly secure;
        if a breach affects your information, we will tell you as the law requires.
      </p>

      <h2 id="retention">How long we keep it</h2>
      <p>
        We keep your information while your account exists. Logs are kept for 30 days. When your account is deleted,
        it is removed as described below.
      </p>

      <h2 id="deleting-your-account">Deleting your account</h2>
      <p>To delete your account and the data associated with it:</p>
      <ol>
        <li>Sign in and open your <Link to="/profile">profile</Link>.</li>
        <li>Under <strong>Delete account</strong>, type your email address to confirm. Password accounts also
          confirm the password, and the authenticator code if two-factor authentication is on.</li>
        <li>Select <strong>Delete my account</strong>.</li>
      </ol>
      <p>
        Your account, profile, sessions, and email subscription are deleted immediately, and you are signed out on
        every device. Copies that remain in encrypted backups and logs are removed automatically within 30 days.
        If you cannot sign in, email {LEGAL.contactEmail} from your account&rsquo;s address and we will delete it
        for you. If you signed in with Facebook, removing ObservatoryGrid from your Facebook settings stops it
        receiving your information, but only the steps above delete the account itself.
      </p>
      <p>
        Accounts terminated under the <Link to="/terms#images">Terms of Service</Link> are deleted in the same way,
        except where the law requires us to preserve material.
      </p>

      <h2 id="your-rights">Your rights</h2>
      <p>
        You can see and correct your name and email preference on your profile, and delete your account at any
        time. Depending on where you live, including in the European Union, the United Kingdom, and California, you
        may also have the right to request a copy of your information, to object to or restrict its use, and to
        complain to a data protection authority. To make a request, email {LEGAL.contactEmail}. We will not
        discriminate against you for exercising these rights.
      </p>

      <h2 id="children">Children</h2>
      <p>
        ObservatoryGrid is for people 18 and over. We do not knowingly collect information from children; if you
        believe a child has created an account, contact us and we will delete it.
      </p>

      <h2 id="changes">Changes to this policy</h2>
      <p>
        We will post any changes here with a new effective date and, for material changes, tell you by email or
        when you next sign in.
      </p>

      <h2 id="contact">Contact</h2>
      <p>Privacy questions and requests: {LEGAL.contactEmail}.</p>
    </article>
  );
}
