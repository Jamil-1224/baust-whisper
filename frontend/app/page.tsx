"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export default function Home() {
  const [online, setOnline] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [statsUnavailable, setStatsUnavailable] = useState(false);

  useEffect(() => {
    const base = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
    let active = true;
    async function refreshStats() {
      try {
        const response = await fetch(`${base}/stats`, { cache: "no-store" });
        if (!response.ok) throw new Error("Chat stats are unavailable.");
        const stats: { online?: unknown; waiting?: unknown } = await response.json();
        if (typeof stats.online !== "number" || typeof stats.waiting !== "number") {
          throw new Error("Chat stats are unavailable.");
        }
        if (active) {
          setOnline(stats.online);
          setWaiting(stats.waiting);
          setStatsUnavailable(false);
        }
      } catch {
        if (active) {
          setOnline(null);
          setWaiting(null);
          setStatsUnavailable(true);
        }
      }
    }

    void refreshStats();
    const timer = setInterval(() => { void refreshStats(); }, 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <main>
      <nav className="nav wrap">
        <Link className="brand" href="/"><span className="brand-mark">✦</span> BAUST Whisper</Link>
        <div className="nav-links"><Link href="/chat">Random chat</Link><Link href="/safety">Safety</Link><Link href="/about">About</Link></div>
      </nav>

      <section className="hero wrap">
        <div className="eyebrow">
          <span className="pulse" /> ANONYMOUS TEXT CONVERSATIONS
          <span className="online-count" aria-live="polite">{online === null ? (statsUnavailable ? "Online count unavailable" : "Checking live count…") : `${online} ${online === 1 ? "visitor" : "visitors"} connected now (includes you)`}</span>
          <span className="online-count" aria-live="polite">{waiting === null ? (statsUnavailable ? "Availability unavailable" : "Checking availability…") : `${waiting} ${waiting === 1 ? "person" : "people"} ready to chat`}</span>
        </div>
        <h1>Sometimes, talking<br /><em>to a stranger feels easier.</em></h1>
        <p className="hero-copy">A simple space to meet someone new, share a thought, or just have a conversation — without creating an account.</p>
        <div className="hero-actions">
          <Link className="button button-primary" href="/chat">Start a conversation <span>→</span></Link>
          <Link className="button button-quiet" href="#how-it-works">How it works</Link>
        </div>
        <div className="hero-note">No registration · Text only · Leave whenever you want</div>
        <div className="hero-art" aria-hidden="true">
          <div className="orbit orbit-one" /><div className="orbit orbit-two" />
          <div className="bubble bubble-a">Hey, how’s your day?</div>
          <div className="bubble bubble-b">Pretty good. You?</div>
          <div className="ghost">◡</div>
          <div className="spark spark-a">✦</div><div className="spark spark-b">✧</div>
        </div>
      </section>

      <section className="wrap info-grid" id="how-it-works">
        <article className="info-card"><div className="info-icon">☾</div><h2>Start without pressure</h2><p>No profile or introduction needed. Join the queue and let a conversation happen naturally.</p></article>
        <article className="info-card"><div className="info-icon">↗</div><h2>Meet someone new</h2><p>Random matching connects you with another visitor who is also waiting to chat.</p></article>
        <article className="info-card"><div className="info-icon">♡</div><h2>You’re in control</h2><p>Skip or end a conversation at any time. Report behaviour that makes you uncomfortable.</p></article>
      </section>

      <section className="notice wrap"><strong>A note about the community</strong><p>BAUST Whisper is designed with the BAUST community in mind, but it does not verify student status. Anyone with the website link may be able to join.</p></section>
      <footer className="footer wrap"><span>© {new Date().getFullYear()} BAUST Whisper · Independent student project</span><div><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/rules">Rules</Link><Link href="/safety">Safety</Link><Link href="/contact">Contact</Link><Link href="/about">About</Link></div></footer>
    </main>
  );
}
