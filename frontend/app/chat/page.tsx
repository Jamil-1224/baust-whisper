"use client";

import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";

type ChatMessage = { id: string; text: string; from: "me" | "stranger"; time: string };
type Status = "starting" | "idle" | "searching" | "connected" | "ended" | "error";
const RULES_VERSION = "2026-12-23";

const starters = [
  "Hey! How’s your day going?",
  "What’s one thing you enjoy doing after classes?",
  "If you could learn any skill, what would it be?",
  "What music have you been listening to lately?",
];

export default function ChatPage() {
  const [status, setStatus] = useState<Status>("starting");
  const [nickname, setNickname] = useState("Quiet Panda");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [notice, setNotice] = useState("");
  const [roomId, setRoomId] = useState("");
  const [partnerLeft, setPartnerLeft] = useState(false);
  const [onlineCount, setOnlineCount] = useState<number | null>(null);
  const [statsUnavailable, setStatsUnavailable] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [gateOpen, setGateOpen] = useState(false);
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [rulesAccepted, setRulesAccepted] = useState(false);
  const [gateError, setGateError] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState("harassment");
  const [reportDetail, setReportDetail] = useState("");
  const [reportResult, setReportResult] = useState("");

  useEffect(() => {
    let active = true;
    const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
    const socketUrl = process.env.NEXT_PUBLIC_SOCKET_URL ?? "http://localhost:4000";

    async function connect() {
      try {
        let token = sessionStorage.getItem("bw_session");
        if (!token) {
          const gate = JSON.parse(sessionStorage.getItem("bw_safety") || "null");
          if (!gate || gate.rulesVersion !== RULES_VERSION || gate.minimumAgeConfirmed !== true || gate.rulesAccepted !== true) {
            setGateOpen(true);
            setStatus("idle");
            setNotice("Review the age requirement and community rules before joining.");
            return;
          }
          const response = await fetch(`${api}/api/session`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              minimumAgeConfirmed: true,
              rulesAccepted: true,
              rulesVersion: RULES_VERSION
            })
          });
          if (!response.ok) throw new Error("Could not create an anonymous session.");
          const data: { token?: unknown } = await response.json();
          if (typeof data.token !== "string" || !data.token) throw new Error("Could not create an anonymous session.");
          token = data.token;
          sessionStorage.setItem("bw_session", data.token);
        }
        if (!active || !token) return;

        const socket = io(socketUrl, { auth: { token }, transports: ["websocket", "polling"] });
        socketRef.current = socket;
        connectionTimer.current = setTimeout(() => {
          if (!socket.connected) {
            setStatus("error");
            setNotice("The chat connection timed out. Retry when you are ready.");
            socket.disconnect();
          }
        }, 15000);

        socket.on("connect", () => { setStatus("starting"); setNotice("Preparing your chat connection…"); });
        socket.on("session:ready", () => {
          if (connectionTimer.current) clearTimeout(connectionTimer.current);
          setStatus("idle"); setNotice("You’re connected. Start when you’re ready.");
        });
        socket.on("connect_error", () => { setStatus("error"); setNotice("Connection failed. Please refresh and try again."); });
        socket.on("match:searching", () => { setStatus("searching"); setNotice("Looking for someone to chat with…"); setMessages([]); setRoomId(""); setPartnerTyping(false); setPartnerLeft(false); });
        socket.on("match:found", (data: { roomId: string; nickname: string; partnerNickname: string }) => {
          if (searchTimer.current) clearTimeout(searchTimer.current);
          setRoomId(data.roomId); setNickname(data.nickname); setStatus("connected"); setMessages([]); setPartnerTyping(false); setPartnerLeft(false);
          setNotice("");
        });
        socket.on("chat:message", (data: { id: string; text: string; nickname: string; createdAt: string }) => {
          setMessages((old) => [...old, { id: data.id, text: data.text, from: "stranger", time: new Date(data.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }]);
        });
        socket.on("chat:sent", (data: { id: string; text: string; createdAt: string }) => {
          setMessages((old) => [...old, { id: data.id, text: data.text, from: "me", time: new Date(data.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }]);
        });
        socket.on("chat:typing", (data: { typing: boolean }) => setPartnerTyping(data.typing));
        socket.on("chat:ended", (data: { reason?: string; partnerLeft?: boolean }) => {
          if (searchTimer.current) clearTimeout(searchTimer.current);
          setStatus("ended"); setPartnerTyping(false); setRoomId(""); setPartnerLeft(data.partnerLeft === true); setNotice(data.reason || "This conversation has ended.");
        });
        socket.on("match:error", (data: { message: string }) => { setStatus("idle"); setNotice(data.message); });
        socket.on("chat:error", (data: { message: string }) => setNotice(data.message));
        socket.on("session:blocked", () => { setStatus("ended"); setNotice("You cannot continue this session."); });
      } catch (error) {
        setStatus("error");
        setNotice(error instanceof Error ? error.message : "Something went wrong.");
      }
    }
    connect();
    return () => {
      active = false;
      if (searchTimer.current) clearTimeout(searchTimer.current);
      if (connectionTimer.current) clearTimeout(connectionTimer.current);
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

    async function refreshOnlineCount() {
      try {
        const response = await fetch(`${api}/stats`, { cache: "no-store" });
        if (!response.ok) throw new Error("Online count is unavailable.");
        const stats: { online?: unknown } = await response.json();
        if (typeof stats.online !== "number") throw new Error("Online count is unavailable.");
        if (active) {
          setOnlineCount(stats.online);
          setStatsUnavailable(false);
        }
      } catch {
        if (active) {
          setOnlineCount(null);
          setStatsUnavailable(true);
        }
      }
    }

    void refreshOnlineCount();
    const timer = setInterval(() => { void refreshOnlineCount(); }, 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, partnerTyping]);

  function findMatch() {
    const savedGate = JSON.parse(sessionStorage.getItem("bw_safety") || "null");
    if (!savedGate || savedGate.rulesVersion !== RULES_VERSION) {
      setGateOpen(true);
      setGateError("");
      return;
    }
    setMessages([]); setNotice("Looking for someone to chat with…"); setStatus("searching"); setPartnerLeft(false);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      socketRef.current?.emit("match:cancel");
      setStatus("idle");
      setNotice("No visitor joined within 45 seconds. Search cancelled. You can retry.");
    }, 45000);
    socketRef.current?.emit("match:find");
  }
  async function acceptSafetyGate() {
    if (!ageConfirmed || !rulesAccepted) {
      setGateError("Confirm that you meet the age requirement and accept the community rules.");
      return;
    }
    const api = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
    try {
      const response = await fetch(`${api}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          minimumAgeConfirmed: true,
          rulesAccepted: true,
          rulesVersion: RULES_VERSION
        })
      });
      const data: { token?: unknown } = await response.json();
      if (!response.ok || typeof data.token !== "string") throw new Error("The safety confirmations could not be saved.");
      sessionStorage.setItem("bw_safety", JSON.stringify({
        minimumAgeConfirmed: true,
        rulesAccepted: true,
        rulesVersion: RULES_VERSION
      }));
      sessionStorage.setItem("bw_session", data.token);
      setGateOpen(false);
      window.location.reload();
    } catch (error) {
      setGateError(error instanceof Error ? error.message : "Could not continue.");
    }
  }
  function retryConnection() {
    window.location.reload();
  }
  function nextMatch() {
    setMessages([]); setRoomId(""); setPartnerTyping(false); setStatus("searching"); setPartnerLeft(false);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      socketRef.current?.emit("match:cancel");
      setStatus("idle");
      setNotice("No new visitor was available. Search cancelled. You can retry.");
    }, 45000);
    socketRef.current?.emit("match:next");
  }
  function endChat() {
    socketRef.current?.emit("chat:end");
    setStatus("ended"); setRoomId(""); setPartnerTyping(false); setPartnerLeft(false); setNotice("Conversation ended. You can start another chat whenever you like.");
  }
  function sendMessage(event: FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value || status !== "connected") return;
    socketRef.current?.emit("chat:send", { text: value });
    setText("");
    socketRef.current?.emit("chat:typing", { typing: false });
  }
  function updateText(value: string) {
    setText(value);
    if (status === "connected") {
      socketRef.current?.emit("chat:typing", { typing: value.length > 0 });
      if (typingTimer.current) clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => socketRef.current?.emit("chat:typing", { typing: false }), 1200);
    }
  }
  function blockVisitor() {
    const confirmed = window.confirm("Block this visitor? This will end the conversation and avoid matching this session with them again.");
    if (!confirmed) return;
    socketRef.current?.emit("chat:block", (result: { ok: boolean; message?: string }) => {
      setStatus("ended");
      setRoomId("");
      setPartnerTyping(false);
      setNotice(result?.message || "Conversation ended.");
    });
  }
  async function report() {
    setReportCategory("harassment");
    setReportDetail("");
    setReportResult("");
    setReportOpen(true);
  }
  function submitReport() {
    socketRef.current?.emit("report:create", { category: reportCategory, reason: reportDetail.trim().slice(0, 300) }, (result: { ok: boolean; message?: string }) => {
      setReportResult(result?.ok ? "Report submitted. Thank you for helping keep the community safer." : (result?.message || "Could not submit report."));
      if (result?.ok) setReportDetail("");
    });
  }
  function cancelSearch() {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    socketRef.current?.emit("match:cancel");
    setStatus("idle");
    setNotice("Search cancelled. You can start again whenever you are ready.");
  }

  const canStart = status === "idle" || status === "ended";
  return (
    <main className="chat-page">
      <nav className="nav wrap"><Link className="brand" href="/"><span className="brand-mark">✦</span> BAUST Whisper</Link><div className="nav-links"><Link href="/">Home</Link><Link href="/safety">Safety</Link></div></nav>
      {gateOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="safety-gate-title">
            <h2 id="safety-gate-title">Before you enter</h2>
            <p>BAUST Whisper is an independent project. It does not verify BAUST student status, and anyone with the link may join.</p>
            <label className="gate-check"><input type="checkbox" checked={ageConfirmed} onChange={(e) => setAgeConfirmed(e.target.checked)} /> I confirm I meet the minimum age of 18+.</label>
            <label className="gate-check"><input type="checkbox" checked={rulesAccepted} onChange={(e) => setRulesAccepted(e.target.checked)} /> I accept the community rules: no sexual content or solicitation, harassment, threats, hate, repeated unwanted contact, personal or private information requests, spam, scams, impersonation, or suspicious links.</label>
            <p className="gate-policy">Minimum age and this rules version require owner confirmation. <Link href="/rules">Read Community Rules</Link> · <Link href="/privacy">Privacy Policy</Link></p>
            {gateError && <p className="modal-error" role="alert">{gateError}</p>}
            <div className="modal-actions"><button className="button button-quiet" onClick={() => setGateOpen(false)}>Go back</button><button className="button button-primary" onClick={acceptSafetyGate}>Accept and continue</button></div>
          </section>
        </div>
      )}
      {reportOpen && (
        <div className="modal-backdrop" role="presentation">
          <section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="report-title">
            <h2 id="report-title">Report this visitor</h2>
            <label htmlFor="report-category">Category</label>
            <select id="report-category" value={reportCategory} onChange={(e) => setReportCategory(e.target.value)}>
              <option value="sexual_content">Sexual content or solicitation</option>
              <option value="harassment">Harassment or repeated unwanted contact</option>
              <option value="personal_data">Personal-data request</option>
              <option value="spam_scam">Spam or scam</option>
              <option value="impersonation">Impersonation</option>
              <option value="threat">Threat</option>
              <option value="other">Other</option>
            </select>
            <label htmlFor="report-detail">Optional details</label>
            <textarea id="report-detail" maxLength={300} value={reportDetail} onChange={(e) => setReportDetail(e.target.value)} />
            {reportResult && <p className="modal-error" role="status">{reportResult}</p>}
            <div className="modal-actions"><button className="button button-quiet" onClick={() => setReportOpen(false)}>Close</button><button className="button button-primary" onClick={submitReport}>Submit report</button></div>
          </section>
        </div>
      )}
      <section className="chat-shell">
        <header className="chat-header">
          <div><div className="chat-kicker">ANONYMOUS CHAT</div><h1>Random conversation</h1><p>Be kind. Be curious. Stay anonymous.</p></div>
          <div className="chat-header-status">
            <span className="online-count chat-online-count" aria-live="polite">
              {onlineCount === null ? (statsUnavailable ? "Online count unavailable" : "Checking online count…") : `${onlineCount} ${onlineCount === 1 ? "visitor" : "visitors"} connected now`}
            </span>
            <span className={`status-pill ${status}`}>{status === "connected" ? "● Connected" : status === "searching" ? "◌ Searching" : status === "error" ? "Connection issue" : "○ Not chatting"}</span>
          </div>
        </header>
        <div className="chat-body">
          {status !== "connected" ? (
            <div className="chat-empty">
              <div className="empty-orb">{status === "searching" ? <span className="loader" /> : "✧"}</div>
              <h2>{status === "searching" ? "Finding someone for you…" : status === "error" ? "Connection unavailable" : partnerLeft ? "Your chat partner left." : status === "ended" ? "This conversation has ended." : "A new conversation starts here."}</h2>
              <p>{partnerLeft ? "The other person left the chat. Find another stranger to continue chatting." : notice || "When you’re ready, find a random person who is also waiting to chat."}</p>
              {status === "searching" ? <button className="button button-quiet" onClick={cancelSearch}>Cancel search</button> : status === "error" ? <button className="button button-primary" onClick={retryConnection}>Retry connection</button> : <button className="button button-primary" onClick={findMatch} disabled={status === "starting"}>{status === "ended" ? "Find another stranger" : "Start random chat"} <span>→</span></button>}
            </div>
          ) : (
            <>
              <div className="conversation-top"><div className="avatar">✦</div><div><strong>Anonymous Stranger</strong><small>Connected · {roomId.slice(0, 8)}</small></div><button className="icon-button report-button" onClick={report} aria-label="Report conversation" title="Report">⚑</button></div>
              <div className="messages">
                <div className="system-message">You’re chatting anonymously. Never share personal information.</div>
                {messages.map((m) => <div key={m.id} className={`message-row ${m.from === "me" ? "mine" : ""}`}><div className="message-bubble"><p>{m.text}</p><time>{m.time}</time></div></div>)}
                {partnerTyping && <div className="typing">Stranger is typing…</div>}
                <div ref={bottomRef} />
              </div>
              <form className="message-form" onSubmit={sendMessage}>
                <input value={text} onChange={(e) => updateText(e.target.value)} maxLength={1000} placeholder="Write a message…" aria-label="Message" />
                <button className="send-button" type="submit" disabled={!text.trim()}>➤</button>
              </form>
              <div className="chat-actions"><button className="button button-primary" onClick={nextMatch}>Next stranger ↗</button><button className="button button-quiet" onClick={endChat}>End chat</button><button className="button button-quiet" onClick={blockVisitor}>Block</button></div>
            </>
          )}
        </div>
        {status === "connected" && <div className="starter-strip"><span>Need an opener?</span>{starters.slice(0, 2).map((s) => <button key={s} onClick={() => setText(s)}>{s}</button>)}</div>}
        {notice && <div className="chat-notice" role="status">{notice}</div>}
        <div className="chat-footnote">Do not share passwords, financial details, your address, or other sensitive information.</div>
      </section>
    </main>
  );
}
