import { useEffect, useState } from 'react';
import { apiFetch } from '../auth/api';
import { Cluster } from '../ui';

const LABELS: Record<string, string> = {
  google: 'Continue with Google',
  facebook: 'Continue with Facebook',
  apple: 'Continue with Apple',
};

/** Social sign-in links. Each is a full-page navigation through the API, which runs the OAuth flow server-side. */
export default function SocialButtons() {
  const [providers, setProviders] = useState<string[]>([]);

  useEffect(() => {
    apiFetch<{ providers: string[] }>('/auth/providers')
      .then((r) => setProviders(r.providers.filter((p) => p in LABELS)))
      .catch(() => setProviders([]));
  }, []);

  if (providers.length === 0) return null;
  return (
    <div className="social">
      <Cluster gap={2}>
        {providers.map((p) => (
          <a key={p} href={`/api/auth/social/${p}`} className={`button social-${p}`}>
            {LABELS[p]}
          </a>
        ))}
      </Cluster>
      <p className="divider"><span>or use your email</span></p>
    </div>
  );
}
