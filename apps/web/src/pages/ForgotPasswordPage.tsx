import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Alert } from '../components/ui';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/auth/forgot-password', { email: email.trim() }, { publicRoute: true });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Demande impossible. Réessayez plus tard.');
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
          <h1>Mot de passe oublié ?</h1>
          <p className="muted small">Indiquez l’adresse email associée à votre compte. Si un compte correspond, un lien de récupération sera envoyé.</p>
          {error && <Alert kind="error">{error}</Alert>}
          {sent ? (
            <Alert kind="success">Si un compte correspond à cette adresse, un lien de récupération lui sera envoyé. Pensez à vérifier vos courriers indésirables.</Alert>
          ) : (
            <form onSubmit={onSubmit}>
              <div className="field">
                <label htmlFor="recovery-email">Adresse email</label>
                <input id="recovery-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
              <button className="btn btn-block btn-lg" type="submit" disabled={busy || !email.trim()}>{busy ? 'Envoi…' : 'Envoyer le lien'}</button>
            </form>
          )}
          <p className="small muted" style={{ textAlign: 'center', marginTop: 20 }}><Link to="/login">← Retour à la connexion</Link></p>
        </div>
      </div>
    </div>
  );
}
