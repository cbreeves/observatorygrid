import { Link } from 'react-router';

/** Shown wherever an account can be created, including through social sign-in. */
export default function LegalNotice() {
  return (
    <p className="hint legal-notice">
      By creating an account or signing in, you agree to the <Link to="/terms">Terms of Service</Link> and
      acknowledge the <Link to="/privacy">Privacy Policy</Link>. Uploading anything but astrophotography ends your
      account immediately.
    </p>
  );
}
