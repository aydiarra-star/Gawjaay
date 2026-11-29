import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Alert } from '../components/ui';

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!token) { setError('Ce lien de récupération est incomplet. Demandez un nouveau lien.'); return; }
    if (password.length < 8) { setError('Le mot de passe doit contenir au moins 8 caractères.'); return; }
    if (password !== confirm) { setError('Les deux mots de passe ne correspondent pas.'); return; }
    setBusy(true);
    try {
      await api.post('/auth/reset-password', { token, password }, { publicRoute: true });
      navigate('/login', { replace: true, state: { passwordReset: true } });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Réinitialisation impossible. Demandez un nouveau lien.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <div className="auth-card">
        <Link to="/" className="brand" style={{ textDecoration: 'none', justifyContent: 'center', marginBottom: 24 }}>
          <span className="brand-mark">G</span>Gaw<span>Jaay</span>
        </Link>
        <div className="card" style={{ padding: 28 }}>
          <h1>Nouveau mot de passe</h1>
          <p className="muted small">Choisissez un mot de passe d’au moins huit caractères. Le lien ne peut être utilisé qu’une seule fois.</p>
          {!token && <Alert kind="error">Ce lien de récupération est incomplet. Demandez un nouveau lien depuis la page de connexion.</Alert>}
          {error && <Alert kind="error">{error}</Alert>}
          <form onSubmit={onSubmit}>
            <div className="field">
              <label htmlFor="new-password">Nouveau mot de passe</label>
              <input id="new-password" type="password" autoComplete="new-password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="confirm-password">Confirmer le mot de passe</label>
              <input id="confirm-password" type="password" autoComplete="new-password" required minLength={8} value={confirm} onChange={(event) => setConfirm(event.target.value)} />
            </div>
            <button className="btn btn-block btn-lg" type="submit" disabled={busy || !token || !password || !confirm}>{busy ? 'Enregistrement…' : 'Enregistrer le mot de passe'}</button>
          </form>
          <p className="small muted" style={{ textAlign: 'center', marginTop: 20 }}><Link to="/login">← Retour à la connexion</Link></p>
        </div>
      </div>
    </div>
  );
}
