// SPDX-License-Identifier: Apache-2.0
// /responses/:id serves two readers (GET /api/responses/{id}, api/src/handlers/responses.ts getOne): the observer who
// owns the response (the answer carries `uploads`) and the request's owner. Ask once, then show the right page.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { ApiError } from '../auth/api';
import { ErrorNote } from '../ui';
import ResearcherResponsePage from './ResearcherResponsePage';
import ResponsePage from './ResponsePage';

export default function ResponseRouter() {
  const { id = '' } = useParams();
  const { call } = useAuth();
  const [who, setWho] = useState<'observer' | 'researcher' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setWho(null);
    setError(null);
    call<{ uploads?: unknown }>(`/responses/${encodeURIComponent(id)}`)
      .then((d) => setWho(d.uploads ? 'observer' : 'researcher'))
      .catch((e) => setError(e instanceof ApiError ? e.message : 'Could not load this response.'));
  }, [call, id]);

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!who) return <p className="muted">Loading…</p>;
  return who === 'observer' ? <ResponsePage /> : <ResearcherResponsePage />;
}
