import { Link } from 'react-router';

export default function Footer() {
  return (
    <footer className="site-footer">
      <span>© {new Date().getFullYear()} ObservatoryGrid</span>
      <Link to="/terms">Terms</Link>
      <Link to="/privacy">Privacy</Link>
      <Link to="/privacy/researchers">Researcher privacy</Link>
    </footer>
  );
}
