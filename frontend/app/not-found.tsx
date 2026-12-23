import Link from "next/link";
export default function NotFound() {
  return <main><nav className="nav wrap"><Link className="brand" href="/">✦ BAUST Whisper</Link></nav><section className="text-page"><div className="eyebrow">404</div><h1>We couldn’t find <em>that page.</em></h1><p>The link may be outdated or the page may have moved.</p><div className="hero-actions"><Link className="button button-primary" href="/">Home</Link><Link className="button button-quiet" href="/safety">Safety</Link></div></section></main>;
}
