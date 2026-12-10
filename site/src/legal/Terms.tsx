import { Link } from 'react-router';
import { usePageTitle } from '../usePageTitle';
import { LEGAL, effectiveDate } from './details';

export default function Terms() {
  usePageTitle('Terms of Service');
  return (
    <article className="page legal">
      <h1>Terms of Service</h1>
      <p className="muted">Effective {effectiveDate}</p>

      <p>
        These terms govern your use of ObservatoryGrid (&ldquo;the Service&rdquo;), operated by its owner
        (&ldquo;we&rdquo; or &ldquo;us&rdquo;). By creating an account or using the Service, you agree to them. If
        you do not agree, do not use the Service.
      </p>

      <h2 id="summary">The short version</h2>
      <ul>
        <li>Behave professionally. Hate, harassment, bullying, profanity, and sexual content are not allowed.</li>
        <li>
          Upload astrophotography only. <strong>If we detect any image that is not astrophotography, we will
          immediately terminate your account and irrevocably delete your data.</strong>
        </li>
        <li>You can delete your account at any time from your profile.</li>
        <li>The Service is provided as is, while it is still being built.</li>
      </ul>

      <h2 id="eligibility">1. Eligibility</h2>
      <p>
        You must be at least 18 years old and able to form a binding agreement to use the Service. Each account
        belongs to one person.
      </p>

      <h2 id="your-account">2. Your account</h2>
      <p>
        Provide accurate information and keep it current. Keep your password and any authenticator app secure,
        and tell us promptly at {LEGAL.contactEmail} if you suspect someone else has used your account. You are
        responsible for activity under your account.
      </p>

      <h2 id="the-service">3. The Service</h2>
      <p>
        ObservatoryGrid is in development. Features, including the marketplace for telescope time, may be added,
        changed, or withdrawn at any time, and the Service may be unavailable from time to time. Any future paid
        features will be offered under additional terms that you will be asked to accept before using them.
      </p>

      <h2 id="professional-conduct">4. Professional conduct</h2>
      <p>
        ObservatoryGrid is a professional community of astronomers and researchers. Everything you contribute,
        including your name, profile, messages, listings, image titles, and descriptions, must meet that standard.
        The following are strictly prohibited:
      </p>
      <ul>
        <li>
          <strong>Hate.</strong> Content or conduct that attacks, demeans, or promotes hostility toward people
          based on race, ethnicity, national origin, religion, caste, sex, gender identity, sexual orientation,
          age, disability, or serious illness.
        </li>
        <li>
          <strong>Harassment and bullying.</strong> Insults, intimidation, threats, repeated unwanted contact,
          encouraging others to target someone, or sharing someone&rsquo;s personal information without consent.
        </li>
        <li>
          <strong>Profanity.</strong> Obscene, vulgar, or profane language, including in names and image titles.
        </li>
        <li>
          <strong>Sexual content.</strong> Sexually explicit or sexually suggestive text or images of any kind.
        </li>
      </ul>
      <p>You also may not:</p>
      <ul>
        <li>break the law, or infringe anyone&rsquo;s copyright, privacy, or other rights;</li>
        <li>impersonate anyone or misrepresent your affiliation with anyone;</li>
        <li>send spam or unsolicited advertising;</li>
        <li>
          probe, scan, or test the Service&rsquo;s security, circumvent its access controls or rate limits, or
          access it by automated means other than those we provide; or
        </li>
        <li>interfere with the Service or with other people&rsquo;s use of it.</li>
      </ul>

      <h2 id="images">5. Astrophotography only</h2>
      <p>
        Images you upload must be astrophotography: images of astronomical objects or phenomena, such as stars,
        planets, the Moon, the Sun (captured safely), nebulae, galaxies, comets, and the night sky, together with
        the calibration frames (darks, flats, and bias frames) used to process them.
      </p>
      <p>
        <strong>
          If we detect any uploaded image that is not astrophotography, we will immediately terminate your account
          and irrevocably delete your data, including your profile and all of your uploads. Termination under this
          section is without prior warning, deleted data cannot be restored, and you may not create another
          account.
        </strong>{' '}
        We may use automated tools and human review to detect such images. The only exception to deletion is where
        the law requires us to preserve material or report it to the authorities, such as suspected child sexual
        abuse material, which we will report.
      </p>
      <p>
        You keep ownership of your images. You give us a non-exclusive, worldwide, royalty-free license to host,
        store, copy, process, and display them only as needed to operate the Service and to show them to the people
        you share them with. The license ends when you delete them or your account, apart from backup copies that
        expire as described in the <Link to="/privacy#deleting-your-account">Privacy Policy</Link>.
      </p>

      <h2 id="enforcement">6. Enforcement</h2>
      <p>
        We may remove content, suspend accounts, or terminate accounts that, in our judgment, violate these terms,
        with or without notice. Violations of section 4 may lead to immediate termination. Violations of section 5
        always do.
      </p>

      <h2 id="ending">7. Deleting your account</h2>
      <p>
        You can delete your account at any time from your <Link to="/profile">profile</Link>. Deletion takes
        effect immediately; remaining copies in encrypted backups and logs are removed within 30 days, as the{' '}
        <Link to="/privacy#deleting-your-account">Privacy Policy</Link> explains. Sections 5 (the license&rsquo;s
        end), 8, 9, and 10 survive the end of these terms.
      </p>

      <h2 id="disclaimer">8. Disclaimer</h2>
      <p>
        The Service is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without warranties of any
        kind, express or implied, including warranties of merchantability, fitness for a particular purpose,
        and non-infringement. We do not warrant that the Service will be uninterrupted, secure, or free of errors,
        or that data will not be lost.
      </p>

      <h2 id="liability">9. Limitation of liability</h2>
      <p>
        To the fullest extent the law allows, we are not liable for any indirect, incidental, special,
        consequential, or punitive damages, or for any loss of data, profits, or goodwill, arising from your use of
        the Service. Our total liability for any claim relating to the Service is limited to the greater of the
        amount you paid us in the twelve months before the claim and US $50. Some jurisdictions do not allow these
        limits, so they may not apply to you in full.
      </p>

      <h2 id="law">10. Governing law</h2>
      <p>
        These terms are governed by the laws of {LEGAL.governingLaw}, without regard to its conflict-of-law
        rules. Disputes will be resolved in the courts located there, unless the law of your place of residence
        gives you the right to bring them elsewhere.
      </p>

      <h2 id="science-requests">11. Science requests and your observations</h2>
      <p>
        Each request states its credit policy. Committing to a request shares the details shown when you commit; it
        doesn&rsquo;t license any data. When you submit a response, you grant the licenses in the{' '}
        <Link to="/legal/observation-license">Observation License</Link> (shown in full before you upload, and linked
        here) to the researcher, their institution, and ObservatoryGrid. ObservatoryGrid hosts submitted files for one
        year after the request closes. Don&rsquo;t upload files that aren&rsquo;t yours to license, or anything other
        than observations and their notes; we may remove responses that break these Terms.
      </p>

      <h2 id="changes">12. Changes to these terms</h2>
      <p>
        We may update these terms. We will post the new version here with a new effective date and, for material
        changes, tell you by email or when you next sign in. Continuing to use the Service after a change takes
        effect means you accept it.
      </p>

      <h2 id="contact">13. Contact</h2>
      <p>Questions about these terms: {LEGAL.contactEmail}.</p>
    </article>
  );
}
