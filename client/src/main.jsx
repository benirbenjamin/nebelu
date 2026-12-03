import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowRight, LogOut, Mail, FileText, Plus, ExternalLink, Bell } from "lucide-react";
import "./style.css";

// Same-origin "/api" works in production on Vercel and in local dev through the
// Vite proxy. Set VITE_API_URL only if the API lives on a different domain.
const API = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const SESSION_KEY = "nb_token";
const DEVICE_KEY = "nb_device";

const money = (n) => (n === 0 ? "Custom quotation" : Number(n).toLocaleString("en-US") + " RWF");
const rwf = (n) => Number(n || 0).toLocaleString("en-US") + " RWF";
const priceLabel = (s) => {
  if (!s || s.price == null || s.price === 0) return "Request a quotation";
  const base = Number(s.price).toLocaleString("en-US") + " RWF";
  if (s.pricingType === "FROM") return "From " + base + (s.priceUnit ? " " + s.priceUnit : "");
  const unit =
    s.priceUnit ||
    ({ MONTHLY: "/month", SESSION: "/session", VIDEO: "/video", PROJECT: "/project" }[s.pricingType] || "");
  return unit ? `${base} ${unit}` : base;
};
const pretty = (s) =>
  (s || "").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());


function readSession() {
  return {
    token: localStorage.getItem(SESSION_KEY) || "",
    deviceToken: localStorage.getItem(DEVICE_KEY) || "",
  };
}
function persistSession(data) {
  if (data?.token) localStorage.setItem(SESSION_KEY, data.token);
  if (data && "deviceToken" in data) {
    if (data.deviceToken) localStorage.setItem(DEVICE_KEY, data.deviceToken);
    else localStorage.removeItem(DEVICE_KEY);
  }
}
function clearSession() {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(DEVICE_KEY);
}

function App() {
  const [token, setToken] = useState(localStorage.getItem(SESSION_KEY) || "");
  const [user, setUser] = useState(null);
  const [page, setPage] = useState("home");
  const [authMode, setAuthMode] = useState("login");
  const [cat, setCat] = useState([]);
  const [requests, setRequests] = useState([]);
  const [summary, setSummary] = useState({});
  const [notice, setNotice] = useState("");
  const [booting, setBooting] = useState(true);
  const [pendingPayment, setPendingPayment] = useState(false);
  const [pendingRef, setPendingRef] = useState("");
  const [notifications, setNotifications] = useState([]);
  const [unread, setUnread] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const [dashboardTab, setDashboardTab] = useState("orders");
  const [focusRequest, setFocusRequest] = useState(null);

  async function request(path, options = {}, authToken = token) {
    const res = await fetch(API + path, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(authToken ? { Authorization: "Bearer " + authToken } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || "Request failed");
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  }
  const api = request;

  function applySession(data) {
    persistSession(data);
    setToken(data.token || localStorage.getItem(SESSION_KEY) || "");
    if (data.user) setUser(data.user);
    return data;
  }

  async function loadWorkspace(me) {
    try {
      const list = await request("/api/requests");
      setRequests(list);
      if (me?.isAdmin) setSummary(await request("/api/admin/summary"));
      else setSummary({});
    } catch (error) {
      if (error.status === 401) logout();
      else setNotice(error.message);
    }
  }

  async function refresh() {
    if (!user) return;
    await loadWorkspace(user);
  }

  async function markAllRead() {
    try {
      await request("/api/notifications/read-all", { method: "POST" });
      setNotifications((list) => list.map((n) => ({ ...n, read: true })));
      setUnread(0);
    } catch (e) {
      setNotice(e.message);
    }
  }

  async function download(path, filename) {
    const res = await fetch(API + path, { headers: token ? { Authorization: "Bearer " + token } : {} });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Download failed");
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function logout() {
    const { deviceToken } = readSession();
    clearSession();
    setToken("");
    setUser(null);
    setRequests([]);
    setSummary({});
    setPage("home");
    if (deviceToken) {
      fetch(API + "/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceToken }),
      }).catch(() => {});
    }
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      const saved = readSession();
      if (saved.token) {
        try {
          const me = await request("/api/me", {}, saved.token);
          if (!alive) return;
          setToken(saved.token);
          setUser(me);
          setPage("dashboard");
          setBooting(false);
          return;
        } catch (error) {
          if (error.status === 401) {
            clearSession();
          } else {
            if (alive) {
              setNotice("Cannot reach the server right now. Please check your connection.");
              setBooting(false);
            }
            return;
          }
        }
      }
      if (saved.deviceToken) {
        try {
          const data = await request(
            "/api/auth/device",
            { method: "POST", body: JSON.stringify({ deviceToken: saved.deviceToken }) },
            ""
          );
          if (!alive) return;
          applySession(data);
          setPage("dashboard");
          setBooting(false);
          return;
        } catch {
          clearSession();
        }
      }
      if (alive) {
        setToken("");
        setBooting(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!user || !token) return;
    loadWorkspace(user);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, token]);

  useEffect(() => {
    if (!user || !token) {
      setNotifications([]);
      setUnread(0);
      return;
    }
    let active = true;
    async function loadNotifications() {
      try {
        const data = await request("/api/notifications");
        if (!active) return;
        setNotifications(data.notifications || []);
        setUnread(data.unread || 0);
      } catch {
        /* ignore polling errors */
      }
    }
    loadNotifications();
    const timer = setInterval(loadNotifications, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, token]);

  useEffect(() => {
    fetch(API + "/api/catalogue")
      .then((r) => r.json())
      .then((d) => setCat(Array.isArray(d) ? d : d.categories || []))
      .catch(() => setNotice("Unable to load the service catalogue. Check the API URL."));
  }, []);

  // BenixPay sends the customer back here after checkout. The signed webhook
  // updates the payment in the database, so poll briefly until it lands.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") === "success") {
      setPendingPayment(true);
      setPendingRef(params.get("ref") || "");
      setNotice("Payment completed. Confirming with BenixPay…");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!pendingPayment || !user) return;
    let tries = 0;
    let cancelled = false;
    let timer;
    async function tick() {
      tries += 1;
      if (pendingRef) {
        try {
          await request("/api/payments/refresh", {
            method: "POST",
            body: JSON.stringify({ reference: pendingRef }),
          });
        } catch {
          /* keep polling */
        }
      }
      if (!cancelled) await loadWorkspace(user);
      if (tries >= 6) {
        clearInterval(timer);
        setPendingPayment(false);
      }
    }
    timer = setInterval(tick, 5000);
    tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPayment, user, pendingRef]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  function openAuth(mode) {
    setAuthMode(mode);
    setPage("auth");
  }

  return (
    <div>
      <header>
        <div className="brand" onClick={() => setPage(user ? "dashboard" : "home")}>
          <b>NEBELURW</b>
          <small>CREATIVE • DIGITAL • TECHNOLOGY</small>
        </div>
        <nav>
          {user ? (
            <>
              <button onClick={() => setPage("dashboard")}>Dashboard</button>
              <button className="bell" onClick={() => setShowNotifications((v) => !v)} title="Notifications">
                <Bell size={18} />
                {unread > 0 && <span className="badge">{unread > 9 ? "9+" : unread}</span>}
              </button>
              <span>{user.email}</span>
              <button onClick={logout} title="Sign out">
                <LogOut size={16} />
              </button>
            </>
          ) : (
            <>
              <button className="navbtn" onClick={() => openAuth("login")}>
                Sign in
              </button>
              <button onClick={() => openAuth("register")}>Create account</button>
            </>
          )}
        </nav>
      </header>

      {user && showNotifications && (
        <div className="notifpanel">
          <div className="notifhead">
            <b>Notifications</b>
            <button onClick={markAllRead}>Mark all read</button>
          </div>
          {notifications.length ? (
            notifications.map((n) => (
              <div
                className={"notif" + (n.read ? "" : " unread")}
                key={n.id}
                onClick={() => {
                  setShowNotifications(false);
                  setDashboardTab("orders");
                  setFocusRequest(n.link || null);
                  setPage("dashboard");
                }}
              >
                <b>{n.title}</b>
                <p>{n.message}</p>
                <small>{new Date(n.createdAt).toLocaleString()}</small>
              </div>
            ))
          ) : (
            <p className="hint">No notifications yet.</p>
          )}
        </div>
      )}

      {notice && (
        <div className="toast" role="status" onClick={() => setNotice("")}>
          <span>{notice}</span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={(event) => {
              event.stopPropagation();
              setNotice("");
            }}
          >
            ×
          </button>
        </div>
      )}

      {booting ? (
        <main>
          <div className="heading">
            <small>LOADING</small>
            <h2>Restoring your session…</h2>
          </div>
        </main>
      ) : (
        <>
          {page === "home" && <Home cat={cat} onBook={() => setPage("book")} />}

          {!user && page === "auth" && (
            <Auth
              mode={authMode}
              onMode={setAuthMode}
              onBack={() => setPage("home")}
              onNotice={setNotice}
              onSession={(data) => {
                applySession(data);
                setPage("dashboard");
              }}
            />
          )}

          {page === "book" && (
            <Booking
              cat={cat}
              api={user ? api : null}
              onSession={(data) => applySession(data)}
              onNotice={setNotice}
              onDone={() => {
                setPage("dashboard");
                // A logged-in user's token is unchanged here, so reload explicitly.
                // For a brand-new guest session the [user, token] effect reloads it.
                if (user) refresh();
              }}
            />
          )}

          {user && page === "dashboard" && (
            <Dashboard
              admin={user.isAdmin}
              requests={requests}
              summary={summary}
              api={api}
              refresh={refresh}
              onNotice={setNotice}
              onBook={() => setPage("book")}
              tab={dashboardTab}
              setTab={setDashboardTab}
              focusRequest={focusRequest}
              onFocusHandled={() => setFocusRequest(null)}
              download={download}
            />
          )}
        </>
      )}

      <footer>
        <b>NEBELURW</b>
        <span>Creative • Digital • Technology · TIN 121693799</span>
      </footer>
    </div>
  );
}

function Home({ cat, onBook }) {
  return (
    <>
      <section className="hero">
        <small>YOUR CREATIVE & DIGITAL PARTNER</small>
        <h1>
          Bring your next idea
          <br />
          <em>to life.</em>
        </h1>
        <p>
          Explore services, view transparent catalogue prices, request a quotation and follow your
          project in one secure portal.
        </p>
        <button className="primary" onClick={onBook}>
          Book a service <ArrowRight />
        </button>
      </section>
      <main>
        <div className="heading">
          <small>WHAT WE DO</small>
          <h2>Services & pricing</h2>
        </div>
        <div className="grid">
          {cat.map((category, i) => (
            <article key={category.id || category.name}>
              <label>0{i + 1}</label>
              <h3>{category.name}</h3>
              {(category.services || []).slice(0, 4).map((it) => (
                <p className="price" key={it.id || it.name}>
                  <span>{it.name}</span>
                  <b>{priceLabel(it)}</b>
                </p>
              ))}
              <button className="link" onClick={onBook}>
                Choose service →
              </button>
            </article>
          ))}
        </div>
      </main>
    </>
  );
}

function Auth({ mode, onMode, onSession, onNotice, onBack }) {
  const titles = {
    login: ["Welcome back", "Sign in with your email and password. Trusted devices stay signed in for a long time."],
    register: [
      "Create your account",
      "Verify your email with a code, then choose a password. This device will stay signed in.",
    ],
    reset: ["Reset your password", "We will email you a code so you can set a new password."],
  };
  const [title, subtitle] = titles[mode] || titles.login;
  return (
    <main className="narrow">
      <div className="heading">
        <small>SECURE ACCOUNT ACCESS</small>
        <h2>{title}</h2>
        <p>{subtitle}</p>
      </div>
      <div className="box">
        <Mail />
        <div className="steps">
          <span className={mode === "login" ? "on" : ""} onClick={() => onMode("login")} style={{ cursor: "pointer" }}>
            1. Sign in
          </span>
          <span className={mode === "register" ? "on" : ""} onClick={() => onMode("register")} style={{ cursor: "pointer" }}>
            2. Create account
          </span>
        </div>
        {mode === "login" && <LoginForm onSession={onSession} onNotice={onNotice} onMode={onMode} />}
        {mode === "register" && <RegisterForm onSession={onSession} onNotice={onNotice} onMode={onMode} />}
        {mode === "reset" && <ResetForm onSession={onSession} onNotice={onNotice} onMode={onMode} />}
        <button type="button" className="link" onClick={onBack}>
          ← Back to home
        </button>
      </div>
    </main>
  );
}

function LoginForm({ onSession, onNotice, onMode }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(API + "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, rememberDevice: remember }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === "NO_PASSWORD") {
          onNotice("Set a password with the emailed code.");
          onMode("reset");
          return;
        }
        throw new Error(data.error || "Could not sign in.");
      }
      onSession(data);
    } catch (e) {
      setError(e.message);
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label>
        Email
        <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      <label>
        Password
        <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" />
      </label>
      <label className="check">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        <span>Remember this device (no code needed for a long time)</span>
      </label>
      {error && <p className="formerror">{error}</p>}
      <button className="primary wide" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <div className="linkstack">
        <button type="button" className="link" onClick={() => onMode("reset")}>
          Forgot password, or first time setting one?
        </button>
        <button type="button" className="link" onClick={() => onMode("register")}>
          New here? Create an account
        </button>
      </div>
    </form>
  );
}

function RegisterForm({ onSession, onNotice, onMode }) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function validate() {
    if (!/^\S+@\S+\.\S+$/.test(email)) return "Enter a valid email.";
    if (password.length < 8) return "Password must be at least 8 characters.";
    if (password !== confirm) return "Passwords do not match.";
    return "";
  }

  async function send(e) {
    e.preventDefault();
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(API + "/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not start registration.");
      setStep(2);
      onNotice("Verification code sent to " + email);
    } catch (e) {
      setError(e.message);
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function verify(e) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("Enter the 6-digit code.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(API + "/api/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, code, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create the account.");
      onSession(data);
    } catch (e) {
      setError(e.message);
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    try {
      const res = await fetch(API + "/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not resend the code.");
      onNotice("A new code was sent to " + email);
    } catch (e) {
      onNotice(e.message);
    }
  }

  if (step === 2) {
    return (
      <form onSubmit={verify}>
        <p>
          A six-digit code was sent to <b>{email}</b>. Enter it below to create your account.
        </p>
        <label>
          Six-digit code
          <input
            required
            inputMode="numeric"
            maxLength="6"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            placeholder="000000"
          />
        </label>
        {error && <p className="formerror">{error}</p>}
        <button className="primary wide" disabled={busy}>
          {busy ? "Creating account…" : "Create account"}
        </button>
        <button type="button" className="link" onClick={resend}>
          Resend code
        </button>
        <button type="button" className="link" onClick={() => setStep(1)}>
          ← Change details
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={send}>
      <label>
        Name (optional)
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
      </label>
      <label>
        Email
        <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      <label>
        Create password
        <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" />
      </label>
      <label>
        Confirm password
        <input required type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Repeat password" />
      </label>
      {error && <p className="formerror">{error}</p>}
      <button className="primary wide" disabled={busy}>
        {busy ? "Sending code…" : "Send verification code"}
      </button>
      <button type="button" className="link" onClick={() => onMode("login")}>
        Already have an account? Sign in
      </button>
    </form>
  );
}

function ResetForm({ onSession, onNotice, onMode }) {
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(e) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError("Enter a valid email.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(API + "/api/auth/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, purpose: "RESET" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send the code.");
      setStep(2);
      onNotice("Reset code sent to " + email);
    } catch (e) {
      setError(e.message);
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function reset(e) {
    e.preventDefault();
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch(API + "/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not reset the password.");
      onSession(data);
    } catch (e) {
      setError(e.message);
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (step === 2) {
    return (
      <form onSubmit={reset}>
        <p>
          Enter the code sent to <b>{email}</b> and choose a new password.
        </p>
        <label>
          Six-digit code
          <input
            required
            inputMode="numeric"
            maxLength="6"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            placeholder="000000"
          />
        </label>
        <label>
          New password
          <input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" />
        </label>
        <label>
          Confirm password
          <input required type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Repeat password" />
        </label>
        {error && <p className="formerror">{error}</p>}
        <button className="primary wide" disabled={busy}>
          {busy ? "Saving…" : "Save password & sign in"}
        </button>
        <button type="button" className="link" onClick={() => setStep(1)}>
          ← Change email
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={send}>
      <label>
        Email
        <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
      </label>
      {error && <p className="formerror">{error}</p>}
      <button className="primary wide" disabled={busy}>
        {busy ? "Sending…" : "Send reset code"}
      </button>
      <button type="button" className="link" onClick={() => onMode("login")}>
        Back to sign in
      </button>
    </form>
  );
}

function Booking({ cat, api, onSession, onNotice, onDone }) {
  const [step, setStep] = useState(1);
  const [categoryId, setCategoryId] = useState("");
  const [service, setService] = useState(null);
  const [brief, setBrief] = useState("");
  const [whatsapp, setWhatsapp] = useState(localStorage.getItem("nb_whatsapp") || "");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const category = cat.find((c) => c.id === categoryId) || null;
  const services = category?.services || [];
  const whatsappOk = /^\+?\d{9,15}$/.test(whatsapp.replace(/[^\d+]/g, ""));

  async function submit() {
    if (!whatsappOk) {
      onNotice("Enter a valid WhatsApp number.");
      return;
    }
    localStorage.setItem("nb_whatsapp", whatsapp);
    if (!api) {
      setStep(4);
      return;
    }
    setBusy(true);
    try {
      await api("/api/requests", {
        method: "POST",
        body: JSON.stringify({
          serviceId: service.id,
          serviceGroup: category?.name,
          serviceName: service.name,
          whatsapp,
          description: brief,
        }),
      });
      onNotice("Service request submitted.");
      onDone?.();
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendOtp(e) {
    if (e) e.preventDefault();
    if (!email.includes("@")) {
      onNotice("Enter a valid email.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(API + "/api/auth/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name, purpose: "SIGNUP" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send the code.");
      setSent(true);
      onNotice("Verification code sent to your email.");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyAndSubmit(e) {
    if (e) e.preventDefault();
    if (otp.length !== 6) {
      onNotice("Enter the 6-digit code.");
      return;
    }
    if (password && password.length < 8) {
      onNotice("Password must be at least 8 characters.");
      return;
    }
    if (password && password !== confirm) {
      onNotice("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(API + "/api/auth/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code: otp, name, password }),
      });
      const auth = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(auth.error || "Verification failed.");
      const created = await fetch(API + "/api/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth.token },
        body: JSON.stringify({
          serviceId: service.id,
          serviceGroup: category?.name,
          serviceName: service.name,
          whatsapp,
          description: brief,
        }),
      });
      const body = await created.json().catch(() => ({}));
      if (!created.ok) throw new Error(body.error || "Could not submit the request.");
      onSession?.(auth);
      onNotice("Email verified. Your service request has been submitted.");
      onDone?.();
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  const step4Ready = sent && otp.length === 6 && (!password || (password.length >= 8 && password === confirm));

  return (
    <main className="narrow">
      <div className="heading">
        <small>STEP-BY-STEP SERVICE REQUEST</small>
        <h2>Plan your project</h2>
        <p>Choose a service, explain your needs and review the catalogue price.</p>
      </div>
      <div className="box">
        <div className="steps">
          {["Service", "Details", "Review"].map((label, i) => (
            <span key={label} className={step >= i + 1 ? "on" : ""}>
              {i + 1}. {label}
            </span>
          ))}
        </div>

        {step === 1 && (
          <>
            <h3>Choose a category</h3>
            {!cat.length && (
              <p className="hint">Services are unavailable right now. Please refresh or try again shortly.</p>
            )}
            <select
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setService(null);
              }}
            >
              <option value="">Select category</option>
              {cat.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {category && (
              <div className="choices">
                {services.map((x) => (
                  <button key={x.id} className={service?.id === x.id ? "chosen" : ""} onClick={() => setService(x)}>
                    <b>{x.name}</b>
                    <strong>{priceLabel(x)}</strong>
                    <small>{x.pricingType === "CUSTOM" ? "Custom quotation" : x.priceUnit || "Catalogue rate"}</small>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <h3>Project details</h3>
            <div className="summary">
              {category?.name} · <b>{service?.name}</b> · {priceLabel(service)}
            </div>
            <label>
              WhatsApp number
              <input
                inputMode="tel"
                value={whatsapp}
                onChange={(e) => setWhatsapp(e.target.value)}
                placeholder="0788123456"
              />
            </label>
            <label>
              Describe the service you need
              <textarea
                rows="7"
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="Describe goals, requirements, deadline, location and other details…"
              />
            </label>
          </>
        )}

        {step === 3 && (
          <>
            <h3>Review before submitting</h3>
            <p>
              <b>Category:</b> {category?.name}
            </p>
            <p>
              <b>Service:</b> {service?.name}
            </p>
            <p>
              <b>Catalogue price:</b> {priceLabel(service)}
            </p>
            <p>
              <b>WhatsApp:</b> {whatsapp}
            </p>
            <p>
              <b>Project brief:</b> {brief}
            </p>
            <div className="notice">
              After submission, you can request a discount or propose another price. The agreed amount is set only
              after admin approval.
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <h3>Verify your email to submit</h3>
            <p>
              We will send a one-time code. If you are new, choose a password so you can sign in on this device next
              time.
            </p>
            <label>
              Your name (optional)
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
            </label>
            <label>
              Email address
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
            </label>
            {!sent ? (
              <button className="primary" disabled={!email.includes("@") || busy} onClick={sendOtp}>
                {busy ? "Sending…" : "Send verification code"}
              </button>
            ) : (
              <>
                <label>
                  Six-digit verification code
                  <input
                    inputMode="numeric"
                    maxLength="6"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                    placeholder="000000"
                  />
                </label>
                <label>
                  Password (for future sign-in)
                  <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Optional for existing accounts" />
                </label>
                <label>
                  Confirm password
                  <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Repeat password" />
                </label>
                <button className="link" onClick={sendOtp}>
                  Resend code
                </button>
              </>
            )}
          </>
        )}

        <div className="actions">
          {step > 1 && <button onClick={() => setStep(step === 4 ? 3 : step - 1)}>← Back</button>}
          {step < 3 ? (
            <button
              className="primary"
              disabled={
                (step === 1 && !service) || (step === 2 && (brief.trim().length < 10 || !whatsappOk)) || busy
              }
              onClick={() => setStep(step + 1)}
            >
              Continue →
            </button>
          ) : step === 3 ? (
            <button className="primary" disabled={busy} onClick={submit}>
              {busy ? "Submitting…" : api ? "Submit request" : "Continue to email verification"}
            </button>
          ) : (
            <button className="primary" disabled={!step4Ready || busy} onClick={verifyAndSubmit}>
              {busy ? "Submitting…" : "Verify & submit request"}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

function Dashboard({ admin, requests, summary, api, refresh, onNotice, onBook, tab, setTab, focusRequest, onFocusHandled, download }) {
  const [selected, setSelected] = useState(null);
  const [proposed, setProposed] = useState("");
  const [reason, setReason] = useState("");
  const [edit, setEdit] = useState({});
  const [phone, setPhone] = useState(localStorage.getItem("nb_phone") || "");
  const [paying, setPaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const current = requests.find((x) => x.id === selected);

  function select(r) {
    setSelected(r.id);
    setEdit({
      status: r.status,
      agreedPrice: r.agreedPrice ?? "",
      decisionNote: r.decisionNote || "",
      reportUrl: r.reportUrl || "",
      reportTitle: r.reportTitle || "",
      updateTitle: "",
      updateMessage: "",
      imageUrl: "",
    });
  }

  useEffect(() => {
    if (!focusRequest) return;
    const target = requests.find((x) => x.id === focusRequest);
    if (target) select(target);
    if (onFocusHandled) onFocusHandled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest, requests]);

  async function negotiate() {
    try {
      await api(`/api/requests/${current.id}/negotiate`, {
        method: "POST",
        body: JSON.stringify({ proposed: +proposed, reason }),
      });
      setProposed("");
      setReason("");
      await refresh();
      onNotice("Price proposal submitted to NebeluRw.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function decide(n, decision) {
    const amount = decision === "APPROVED" ? Number(prompt("Approved amount in RWF", n.proposed)) : undefined;
    if (decision === "APPROVED" && !(amount > 0)) return;
    const note = prompt("Message to client (optional)", "") || "";
    try {
      await api(`/api/admin/negotiations/${n.id}/decision`, {
        method: "POST",
        body: JSON.stringify({ decision, approvedAmount: amount, adminNote: note }),
      });
      await refresh();
      onNotice("Decision saved and client notified.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function save() {
    setSaving(true);
    setSaveMsg("");
    try {
      await api(`/api/admin/requests/${current.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...edit,
          agreedPrice: edit.agreedPrice === "" ? undefined : Number(edit.agreedPrice),
        }),
      });
      await refresh();
      setSaveMsg("Saved. The client was notified by email and in-app.");
      onNotice("Service updated and client notified.");
    } catch (e) {
      setSaveMsg(e.message);
      onNotice(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function refreshPayment(payment) {
    try {
      const result = await api("/api/payments/refresh", {
        method: "POST",
        body: JSON.stringify({ reference: payment.reference }),
      });
      await refresh();
      onNotice(`Payment status: ${pretty(result.status)}.`);
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function sendInvoice(request) {
    try {
      await api(`/api/admin/requests/${request.id}/invoice/send`, { method: "POST" });
      onNotice(`Invoice sent to ${request.user?.email || "the client"}.`);
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function pay() {
    setPaying(true);
    try {
      localStorage.setItem("nb_phone", phone);
      const data = await api(`/api/requests/${current.id}/pay`, {
        method: "POST",
        body: JSON.stringify({ phone }),
      });
      if (!data.checkout_url) throw new Error("BenixPay did not return a checkout link.");
      window.location.href = data.checkout_url;
    } catch (e) {
      onNotice(e.message);
      setPaying(false);
    }
  }

  return (
    <main>
      <div className="heading">
        <small>{admin ? "ADMINISTRATION" : "CLIENT PORTAL"}</small>
        <h2>{admin ? "Service operations" : "Your service dashboard"}</h2>
        <p>
          {admin
            ? "Review requests, approve prices and publish progress."
            : "Track your requests, agreed prices and project reports."}
        </p>
      </div>

      {admin && (
        <div className="tabs">
          {[
            ["overview", "Overview"],
            ["orders", "Orders"],
            ["transactions", "Transactions"],
            ["users", "Users"],
            ["catalogue", "Service catalogue"],
            ["settings", "Settings"],
          ].map(([key, label]) => (
            <button key={key} className={tab === key ? "on" : ""} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
      )}

      {admin && tab === "orders" && (
        <div className="stats">
          {["total", "pending", "inProgress", "completed"].map((k) => (
            <div key={k}>
              <small>{k}</small>
              <b>{summary[k] ?? 0}</b>
            </div>
          ))}
        </div>
      )}

      {!admin && (
        <button className="primary" onClick={onBook}>
          <Plus /> New service request
        </button>
      )}

      {admin && tab === "orders" && (
        <div className="admincreate">
          <button className="primary" onClick={() => setShowCreate((value) => !value)}>
            <Plus /> {showCreate ? "Close new request" : "New request for client"}
          </button>
          {showCreate && (
            <AdminCreateRequest
              api={api}
              onNotice={onNotice}
              onDone={() => {
                setShowCreate(false);
                refresh();
              }}
            />
          )}
        </div>
      )}

      {admin && tab === "overview" ? (
        <AdminOverview api={api} onNotice={onNotice} />
      ) : admin && tab === "transactions" ? (
        <AdminTransactions api={api} onNotice={onNotice} download={download} />
      ) : admin && tab === "users" ? (
        <AdminUsers api={api} onNotice={onNotice} />
      ) : admin && tab === "catalogue" ? (
        <CatalogueManager api={api} onNotice={onNotice} />
      ) : admin && tab === "settings" ? (
        <AdminSettings api={api} onNotice={onNotice} />
      ) : (
      <div className="dashgrid">
        <section className="box">
          <h3>Service requests</h3>
          {requests.map((r) => (
            <button className="request" key={r.id} onClick={() => select(r)}>
              <div>
                <b>{r.serviceName}</b>
                <small>
                  {r.reference} · {r.user?.email || ""}
                </small>
              </div>
              <span className="pill">{pretty(r.status)}</span>
              <strong>{money(r.agreedPrice ?? r.cataloguePrice)}</strong>
            </button>
          ))}
          {!requests.length && <p>No requests yet.</p>}
        </section>

        <section className="box">
          <h3>{current ? current.serviceName : "Select a request"}</h3>
          {current && (
            <>
              <small>
                {current.reference} · {current.user?.email}
              </small>
              <div className="summary">
                <p>
                  Catalogue price: <b>{money(current.cataloguePrice)}</b>
                </p>
                <p>
                  Agreed price:{" "}
                  <b>{current.agreedPrice == null ? "Awaiting agreement" : money(current.agreedPrice)}</b>
                </p>
                {current.whatsapp && (
                  <p>
                    WhatsApp: <b>{current.whatsapp}</b>
                  </p>
                )}
                {current.payments?.[0] && (
                  <p>
                    Payment: <b>{pretty(current.payments[0].status)}</b> · {money(current.payments[0].amount)}
                  </p>
                )}
                {current.invoiceToken && (
                  <p>
                    Invoice: <b>{current.invoiceNumber}</b> ·{" "}
                    {current.invoicePaidAt || current.payments?.some((p) => p.status === "PAID")
                      ? "Paid"
                      : "Awaiting payment"}
                  </p>
                )}
              </div>
              <h4>Project brief</h4>
              <p>{current.description}</p>
              <div className="inlineactions">
                {current.whatsapp && (
                  <a
                    className="ghostbtn"
                    href={`https://wa.me/${String(current.whatsapp).replace(/[^\d]/g, "")}?text=${encodeURIComponent(
                      `Hello from NebeluRw regarding ${current.reference}.`
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    WhatsApp client
                  </a>
                )}
                {current.invoiceToken && (
                  <a
                    className="ghostbtn"
                    href={`${API}/api/invoices/${current.invoiceToken}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open invoice
                  </a>
                )}
                {admin && current.invoiceToken && (
                  <button className="ghostbtn" onClick={() => sendInvoice(current)}>
                    Send invoice by email
                  </button>
                )}
              </div>

              {!admin &&
                (() => {
                  const amount = current.agreedPrice ?? current.cataloguePrice;
                  const latest = current.payments?.[0];
                  return (
                    <>
                      <h4>Payment</h4>
                      {latest?.status === "PAID" ? (
                        <div className="proposal">
                          <b>Paid {money(latest.amount)}</b>
                          <p>Received through BenixPay. Thank you.</p>
                        </div>
                      ) : (
                        <>
                          {latest?.status === "PENDING" && (
                            <>
                              <p className="hint">A payment is pending. Complete the BenixPay page or start again.</p>
                              <button className="ghostbtn" style={{ marginBottom: 10 }} onClick={() => refreshPayment(latest)}>
                                Refresh payment status
                              </button>
                            </>
                          )}
                          {latest?.status === "FAILED" && (
                            <p className="hint">Your last payment did not complete. You can try again.</p>
                          )}
                          {amount > 0 ? (
                            <>
                              <label>
                                Mobile money number
                                <input
                                  value={phone}
                                  onChange={(e) => setPhone(e.target.value)}
                                  placeholder="0788123456"
                                  inputMode="tel"
                                />
                              </label>
                              <button className="primary" onClick={pay} disabled={paying}>
                                {paying ? "Starting…" : `Pay ${money(amount)} with BenixPay`}
                              </button>
                              <p className="hint">
                                You will be redirected to BenixPay to pay with MTN MoMo, Airtel Money or card.
                              </p>
                            </>
                          ) : (
                            <p>Awaiting a quotation from NebeluRw before payment.</p>
                          )}
                        </>
                      )}
                    </>
                  );
                })()}

              {!admin && (
                <>
                  <h4>Request a discount or different price</h4>
                  <label>
                    Proposed amount (RWF)
                    <input type="number" value={proposed} onChange={(e) => setProposed(e.target.value)} />
                  </label>
                  <label>
                    Reason
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} />
                  </label>
                  <button className="primary" onClick={negotiate}>
                    Send proposal
                  </button>
                </>
              )}

              {current.negotiations?.map((n) => (
                <div className="proposal" key={n.id}>
                  <b>Proposed: {money(n.proposed)}</b> · {n.decision}
                  <p>{n.reason}</p>
                  {n.approvedAmount && <p>Approved: {money(n.approvedAmount)}</p>}
                  {n.adminNote && <p>{n.adminNote}</p>}
                  {admin && n.decision === "PENDING" && (
                    <>
                      <button className="primary" onClick={() => decide(n, "APPROVED")}>
                        Approve & set amount
                      </button>{" "}
                      <button onClick={() => decide(n, "DECLINED")}>Decline</button>
                    </>
                  )}
                </div>
              ))}

              {admin && (
                <>
                  <h4>Update request</h4>
                  <label>
                    Status
                    <select value={edit.status || current.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}>
                      {[
                        "SUBMITTED",
                        "UNDER_REVIEW",
                        "QUOTATION_SENT",
                        "APPROVED",
                        "IN_PROGRESS",
                        "WAITING_FOR_CLIENT",
                        "COMPLETED",
                        "CANCELLED",
                      ].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Agreed amount (RWF)
                    <input
                      type="number"
                      value={edit.agreedPrice ?? ""}
                      onChange={(e) => setEdit({ ...edit, agreedPrice: e.target.value })}
                    />
                  </label>
                  <label>
                    Quotation / decision note
                    <textarea
                      value={edit.decisionNote || ""}
                      onChange={(e) => setEdit({ ...edit, decisionNote: e.target.value })}
                    />
                  </label>
                  <label>
                    Progress title
                    <input
                      value={edit.updateTitle || ""}
                      onChange={(e) => setEdit({ ...edit, updateTitle: e.target.value })}
                      placeholder="e.g. Draft design ready"
                    />
                  </label>
                  <label>
                    Progress message
                    <textarea
                      value={edit.updateMessage || ""}
                      onChange={(e) => setEdit({ ...edit, updateMessage: e.target.value })}
                    />
                  </label>
                  <label>
                    Progress image URL
                    <input
                      value={edit.imageUrl || ""}
                      onChange={(e) => setEdit({ ...edit, imageUrl: e.target.value })}
                    />
                  </label>
                  <label>
                    Final report URL
                    <input
                      value={edit.reportUrl || ""}
                      onChange={(e) => setEdit({ ...edit, reportUrl: e.target.value })}
                    />
                  </label>
                  <label>
                    Report title
                    <input
                      value={edit.reportTitle || ""}
                      onChange={(e) => setEdit({ ...edit, reportTitle: e.target.value })}
                    />
                  </label>
                  {saveMsg && <p className={saveMsg.indexOf("Saved") === 0 ? "hint" : "formerror"}>{saveMsg}</p>}
                  <button className="primary" onClick={save} disabled={saving}>
                    {saving ? "Saving…" : "Save update & notify client"}
                  </button>
                </>
              )}

              {!admin && (
                <>
                  <h4>Project timeline</h4>
                  {current.activities?.map((a) => (
                    <div className="activity" key={a.id}>
                      <b>{a.title}</b>
                      <p>{a.message}</p>
                      <small>{new Date(a.createdAt).toLocaleString()}</small>
                      {a.imageUrl && (
                        <a href={a.imageUrl} target="_blank" rel="noreferrer">
                          View image <ExternalLink size={14} />
                        </a>
                      )}
                    </div>
                  ))}
                  {current.reportUrl && (
                    <a href={current.reportUrl} target="_blank" rel="noreferrer" className="report">
                      <FileText /> {current.reportTitle || "Open final report"} <ExternalLink />
                    </a>
                  )}
                </>
              )}
            </>
          )}
        </section>
      </div>
      )}
    </main>
  );
}

function AdminOverview({ api, onNotice }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setData(await api("/api/admin/analytics"));
    } catch (e) {
      onNotice(e.message);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sendReport() {
    setBusy(true);
    try {
      await api("/api/admin/monthly-report", { method: "POST" });
      onNotice("Monthly report sent to the admin email.");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <p>Loading analytics…</p>;
  const maxRevenue = Math.max(1, ...data.series.map((s) => s.revenue));

  return (
    <div className="overview">
      <div className="metricgrid">
        <div className="metric"><small>Order value (agreed)</small><b>{rwf(data.revenue.total)}</b></div>
        <div className="metric"><small>This month (agreed)</small><b>{rwf(data.revenue.thisMonth)}</b></div>
        <div className="metric"><small>Collected (paid)</small><b>{rwf(data.revenue.collected)}</b></div>
        <div className="metric"><small>Outstanding</small><b>{rwf(data.revenue.outstanding)}</b></div>
        <div className="metric"><small>Total users</small><b>{data.totalUsers}</b><span>+{data.newUsersMonth} this month</span></div>
        <div className="metric"><small>Total requests</small><b>{data.totalRequests}</b><span>+{data.requestsMonth} this month</span></div>
        <div className="metric"><small>Paid payments</small><b>{data.payments.paid}</b></div>
        <div className="metric"><small>Pending</small><b>{data.payments.pending}</b></div>
        <div className="metric"><small>Failed / cancelled</small><b>{data.payments.failed}</b></div>
      </div>

      <section className="box">
        <div className="boxhead">
          <h3>Revenue, last 6 months</h3>
          <button className="ghostbtn" onClick={sendReport} disabled={busy}>
            {busy ? "Sending…" : "Send monthly report"}
          </button>
        </div>
        <div className="bars">
          {data.series.map((s) => (
            <div className="barcol" key={s.month}>
              <span className="barvalue">{s.revenue ? Math.round(s.revenue).toLocaleString("en-US") : ""}</span>
              <div
                className="bar"
                style={{ height: `${Math.max(4, (s.revenue / maxRevenue) * 100)}%` }}
                title={`${s.month}: ${rwf(s.revenue)}`}
              />
              <small>{s.month.slice(5)}/{s.month.slice(2, 4)}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="box">
        <h3>Top services</h3>
        {data.topServices.length ? (
          data.topServices.map((s) => (
            <div className="listrow" key={s.serviceName}>
              <span>{s.serviceName}</span>
              <b>{s._count._all}</b>
            </div>
          ))
        ) : (
          <p className="hint">No requests yet.</p>
        )}
      </section>
    </div>
  );
}

function AdminTransactions({ api, onNotice, download }) {
  const [payments, setPayments] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const query = status ? `?status=${encodeURIComponent(status)}` : "";
      const [pays, invs] = await Promise.all([
        api(`/api/admin/payments${query}`),
        api("/api/admin/invoices"),
      ]);
      setPayments(pays);
      setInvoices(invs);
    } catch (e) {
      onNotice(e.message);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function exportCsv() {
    setBusy(true);
    try {
      await download("/api/admin/invoices.csv", "nebelurw-invoices.csv");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendInvoice(invoice) {
    try {
      await api(`/api/admin/requests/${invoice.id}/invoice/send`, { method: "POST" });
      onNotice(`Invoice sent to ${invoice.clientEmail}.`);
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function refreshPayment(payment) {
    try {
      await api("/api/payments/refresh", {
        method: "POST",
        body: JSON.stringify({ reference: payment.reference }),
      });
      await load();
      onNotice("Payment status refreshed.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  return (
    <div className="adminops">
      <section className="box">
        <div className="boxhead">
          <h3>Transactions</h3>
          <div className="boxactions">
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              <option value="PAID">Paid</option>
              <option value="PENDING">Pending</option>
              <option value="FAILED">Failed</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
            <button className="ghostbtn" onClick={load}>Refresh</button>
          </div>
        </div>
        <div className="tablewrap">
          <table className="datatable">
            <thead><tr><th>Date</th><th>Client</th><th>Order</th><th>Amount</th><th>Status</th><th>Method</th><th></th></tr></thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td>{new Date(p.createdAt).toLocaleDateString()}</td>
                  <td>{p.request?.user?.email}<br/><small>{p.request?.user?.name || ""}</small></td>
                  <td>{p.request?.reference}<br/><small>{p.reference}</small></td>
                  <td>{rwf(p.amount)}</td>
                  <td><span className={`pill ${String(p.status).toLowerCase()}`}>{pretty(p.status)}</span></td>
                  <td>{p.method || p.mode || "—"}</td>
                  <td>
                    {p.request?.invoiceToken && (
                      <a className="ghostbtn" href={`${API}/api/invoices/${p.request.invoiceToken}`} target="_blank" rel="noreferrer">Invoice</a>
                    )}{" "}
                    {p.status === "PENDING" && (
                      <button className="ghostbtn" onClick={() => refreshPayment(p)}>Refresh</button>
                    )}
                  </td>
                </tr>
              ))}
              {!payments.length && <tr><td colSpan="7">No transactions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="box">
        <div className="boxhead">
          <h3>Invoices</h3>
          <button className="ghostbtn" onClick={exportCsv} disabled={busy}>{busy ? "Exporting…" : "Export CSV"}</button>
        </div>
        <div className="tablewrap">
          <table className="datatable">
            <thead><tr><th>Invoice</th><th>Client</th><th>Service</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {invoices.map((inv) => (
                <tr key={inv.id}>
                  <td>{inv.invoiceNumber}</td>
                  <td>{inv.clientEmail}<br/><small>{inv.clientName || ""}</small></td>
                  <td>{inv.serviceName}</td>
                  <td>{rwf(inv.amount)}</td>
                  <td><span className={`pill ${inv.paid ? "paid" : "pending"}`}>{inv.paid ? "Paid" : "Unpaid"}</span></td>
                  <td className="rowactions">
                    <a className="ghostbtn" href={`${API}/api/invoices/${inv.invoiceToken}`} target="_blank" rel="noreferrer">Open</a>
                    <button className="ghostbtn" onClick={() => sendInvoice(inv)}>Email</button>
                    {inv.whatsapp && (
                      <a className="ghostbtn" href={`https://wa.me/${String(inv.whatsapp).replace(/[^\d]/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function AdminUsers({ api, onNotice }) {
  const [users, setUsers] = useState([]);
  const [notesDraft, setNotesDraft] = useState({});
  const [compose, setCompose] = useState(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);
  const [editUser, setEditUser] = useState(null);
  const ORDER_STATUSES = [
    "SUBMITTED",
    "UNDER_REVIEW",
    "QUOTATION_SENT",
    "APPROVED",
    "IN_PROGRESS",
    "WAITING_FOR_CLIENT",
    "COMPLETED",
    "CANCELLED",
  ];

  async function load() {
    try {
      setUsers(await api("/api/admin/users"));
    } catch (e) {
      onNotice(e.message);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function openUser(user) {
    try {
      setDetail(await api(`/api/admin/users/${user.id}`));
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function setOrderStatus(order, status) {
    try {
      await api(`/api/admin/requests/${order.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      onNotice(`Order ${order.reference} set to ${pretty(status)}.`);
      if (detail) await openUser({ id: detail.id });
      await load();
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function markPaid(order) {
    if (!window.confirm(`Mark ${order.reference} as paid?`)) return;
    try {
      await api(`/api/admin/requests/${order.id}/payment/manual`, { method: "POST" });
      onNotice(`Payment confirmed for ${order.reference}.`);
      if (detail) await openUser({ id: detail.id });
      await load();
    } catch (e) {
      onNotice(e.message);
    }
  }

  function startEdit(user) {
    setEditUser({
      id: user.id,
      name: user.name || "",
      email: user.email,
      notes: user.notes || "",
      active: user.active,
      password: "",
    });
  }

  async function saveUser(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/admin/users/${editUser.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editUser.name,
          email: editUser.email,
          notes: editUser.notes,
          active: editUser.active,
          password: editUser.password || undefined,
        }),
      });
      onNotice("User updated.");
      const id = editUser.id;
      setEditUser(null);
      await load();
      if (detail && detail.id === id) await openUser({ id });
    } catch (error) {
      onNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(user) {
    try {
      await api(`/api/admin/users/${user.id}`, { method: "PATCH", body: JSON.stringify({ active: !user.active }) });
      await load();
      onNotice(user.active ? "User disabled." : "User enabled.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function saveNotes(user) {
    try {
      await api(`/api/admin/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ notes: notesDraft[user.id] ?? user.notes ?? "" }),
      });
      await load();
      onNotice("Notes saved.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function sendEmail(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/admin/email", { method: "POST", body: JSON.stringify(compose) });
      onNotice(`Email sent to ${compose.email}.`);
      setCompose(null);
    } catch (error) {
      onNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adminops">
      {editUser && (
        <form className="box adminform" onSubmit={saveUser}>
          <h4>Edit {editUser.email}</h4>
          <div className="two">
            <label>Name<input value={editUser.name} onChange={(e) => setEditUser({ ...editUser, name: e.target.value })} /></label>
            <label>Email<input required type="email" value={editUser.email} onChange={(e) => setEditUser({ ...editUser, email: e.target.value })} /></label>
          </div>
          <label>
            New password (optional)
            <input
              type="password"
              value={editUser.password}
              onChange={(e) => setEditUser({ ...editUser, password: e.target.value })}
              placeholder="Leave blank to keep the current password"
            />
          </label>
          <label>Internal notes<textarea rows="3" value={editUser.notes} onChange={(e) => setEditUser({ ...editUser, notes: e.target.value })} /></label>
          <label className="check">
            <input type="checkbox" checked={editUser.active} onChange={(e) => setEditUser({ ...editUser, active: e.target.checked })} />
            <span>Account active</span>
          </label>
          <div className="actions">
            <button type="button" onClick={() => setEditUser(null)}>Cancel</button>
            <button className="primary" disabled={busy}>{busy ? "Saving…" : "Save user"}</button>
          </div>
        </form>
      )}

      {detail && (
        <section className="box">
          <div className="boxhead">
            <h3>{detail.name || detail.email} — orders</h3>
            <button className="ghostbtn" onClick={() => setDetail(null)}>Close</button>
          </div>
          <p className="hint">
            {detail.email} · {detail.active ? "Active" : "Disabled"} · {detail.requests.length} orders
          </p>
          <div className="tablewrap">
            <table className="datatable">
              <thead>
                <tr><th>Order</th><th>Service</th><th>Status</th><th>Amount</th><th>Payment</th><th>Invoice</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {detail.requests.map((order) => (
                  <tr key={order.id}>
                    <td>{order.reference}<br/><small>{new Date(order.createdAt).toLocaleDateString()}</small></td>
                    <td>{order.serviceName}</td>
                    <td>
                      <select value={order.status} onChange={(e) => setOrderStatus(order, e.target.value)}>
                        {ORDER_STATUSES.map((s) => (
                          <option key={s} value={s}>{pretty(s)}</option>
                        ))}
                      </select>
                    </td>
                    <td>{rwf(order.agreedPrice ?? order.cataloguePrice ?? 0)}</td>
                    <td>
                      <span className={`pill ${String(order.paymentStatus).toLowerCase().replace(/\s/g, "-")}`}>
                        {pretty(order.paymentStatus)}
                      </span>
                    </td>
                    <td>
                      {order.invoiceToken ? (
                        <a className="ghostbtn" href={`${API}/api/invoices/${order.invoiceToken}`} target="_blank" rel="noreferrer">
                          Open
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="rowactions">
                      {order.paymentStatus !== "PAID" && (
                        <button className="ghostbtn" onClick={() => markPaid(order)}>Mark paid</button>
                      )}
                    </td>
                  </tr>
                ))}
                {!detail.requests.length && <tr><td colSpan="7">No orders for this user.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {compose && (
        <form className="box adminform" onSubmit={sendEmail}>
          <h4>Email {compose.email}</h4>
          <label>Subject<input required value={compose.subject} onChange={(e) => setCompose({ ...compose, subject: e.target.value })} /></label>
          <label>Message<textarea rows="5" required value={compose.message} onChange={(e) => setCompose({ ...compose, message: e.target.value })} /></label>
          <div className="actions">
            <button type="button" onClick={() => setCompose(null)}>Cancel</button>
            <button className="primary" disabled={busy}>{busy ? "Sending…" : "Send email"}</button>
          </div>
        </form>
      )}

      <section className="box">
        <div className="boxhead">
          <h3>Users ({users.length})</h3>
          <button className="ghostbtn" onClick={load}>Refresh</button>
        </div>
        <div className="tablewrap">
          <table className="datatable">
            <thead><tr><th>User</th><th>Requests</th><th>Spent</th><th>Status</th><th>Notes</th><th>Actions</th></tr></thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td><b>{user.name || user.email}</b><br/><small>{user.email}</small></td>
                  <td>{user.requests}</td>
                  <td>{rwf(user.spent)}</td>
                  <td><span className={`pill ${user.active ? "paid" : "failed"}`}>{user.active ? "Active" : "Disabled"}</span></td>
                  <td>
                    <input
                      value={notesDraft[user.id] ?? user.notes ?? ""}
                      onChange={(e) => setNotesDraft({ ...notesDraft, [user.id]: e.target.value })}
                      placeholder="Internal note"
                    />
                    <button className="ghostbtn" onClick={() => saveNotes(user)}>Save</button>
                  </td>
                  <td className="rowactions">
                    <button className="ghostbtn" onClick={() => openUser(user)}>Orders</button>
                    <button className="ghostbtn" onClick={() => startEdit(user)}>Edit</button>
                    <button className="ghostbtn" onClick={() => setCompose({ email: user.email, subject: "Message from NebeluRw", message: "" })}>Email</button>
                    {user.whatsapp && (
                      <a className="ghostbtn" href={`https://wa.me/${String(user.whatsapp).replace(/[^\d]/g, "")}`} target="_blank" rel="noreferrer">WhatsApp</a>
                    )}
                    <button className="ghostbtn" onClick={() => toggleActive(user)}>{user.active ? "Disable" : "Enable"}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function AdminSettings({ api, onNotice }) {
  const [settings, setSettings] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api("/api/admin/settings")
      .then(setSettings)
      .catch((e) => onNotice(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(settings) });
      setSettings(saved);
      onNotice("Settings saved.");
    } catch (error) {
      onNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendReport() {
    setBusy(true);
    try {
      await api("/api/admin/monthly-report", { method: "POST" });
      onNotice("Monthly report sent to the admin email.");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!settings) return <p>Loading settings…</p>;

  return (
    <div className="adminops">
      <form className="box adminform" onSubmit={save}>
        <h3>Company settings</h3>
        <p className="hint">Used in invoices, emails and the monthly report.</p>
        <div className="two">
          <label>Company name<input value={settings.companyName || ""} onChange={(e) => setSettings({ ...settings, companyName: e.target.value })} /></label>
          <label>Email<input value={settings.email || ""} onChange={(e) => setSettings({ ...settings, email: e.target.value })} /></label>
        </div>
        <div className="two">
          <label>Phone<input value={settings.phone || ""} onChange={(e) => setSettings({ ...settings, phone: e.target.value })} /></label>
          <label>WhatsApp<input value={settings.whatsapp || ""} onChange={(e) => setSettings({ ...settings, whatsapp: e.target.value })} /></label>
        </div>
        <label>Website<input value={settings.website || ""} onChange={(e) => setSettings({ ...settings, website: e.target.value })} /></label>
        <label>Invoice footer<textarea value={settings.invoiceFooter || ""} onChange={(e) => setSettings({ ...settings, invoiceFooter: e.target.value })} /></label>
        <div className="actions"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button></div>
      </form>
      <section className="box">
        <h3>Monthly report</h3>
        <p className="hint">Vercel sends this automatically on the 1st of each month. You can also send it now.</p>
        <button className="ghostbtn" onClick={sendReport} disabled={busy}>Send monthly report now</button>
      </section>
    </div>
  );
}

function AdminCreateRequest({ api, onNotice, onDone }) {
  const [cat, setCat] = useState([]);
  const [users, setUsers] = useState([]);
  const [existing, setExisting] = useState(null);
  const [form, setForm] = useState({ email: "", name: "", whatsapp: "", serviceId: "", description: "", agreedPrice: "", status: "SUBMITTED" });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(API + "/api/catalogue")
      .then((r) => r.json())
      .then((d) => setCat(Array.isArray(d) ? d : d.categories || []))
      .catch(() => {});
    api("/api/admin/users")
      .then(setUsers)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function lookupEmail() {
    const match = users.find((u) => u.email.toLowerCase() === form.email.trim().toLowerCase());
    setExisting(match || null);
    if (match) {
      setForm((prev) => ({
        ...prev,
        name: prev.name || match.name || "",
        whatsapp: prev.whatsapp || match.whatsapp || "",
      }));
    }
  }

  const services = cat.flatMap((c) => (c.services || []).map((s) => ({ ...s, categoryName: c.name })));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/admin/requests", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          agreedPrice: form.agreedPrice === "" ? null : Number(form.agreedPrice),
        }),
      });
      onNotice("Request created and invoice emailed to the client.");
      setForm({ email: "", name: "", whatsapp: "", serviceId: "", description: "", agreedPrice: "", status: "SUBMITTED" });
      setExisting(null);
      onDone?.();
    } catch (error) {
      onNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="box adminform" onSubmit={submit}>
      <h3>New request for a client</h3>
      <p className="hint">For clients who contact you outside the website. An account is created automatically and the invoice is emailed.</p>
      <div className="two">
        <label>
          Client email
          <input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} onBlur={lookupEmail} />
          {existing && (
            <span className="hint">Existing client: {existing.name || existing.email} · {existing.requests} orders · {rwf(existing.spent)} paid</span>
          )}
        </label>
        <label>Client name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      </div>
      <div className="two">
        <label>WhatsApp number<input required value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} placeholder="0788123456" /></label>
        <label>
          Status
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            {["SUBMITTED", "UNDER_REVIEW", "APPROVED", "IN_PROGRESS", "COMPLETED"].map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
      </div>
      <label>
        Service
        <select required value={form.serviceId} onChange={(e) => setForm({ ...form, serviceId: e.target.value })}>
          <option value="">Select a service</option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>{s.categoryName} — {s.name} ({priceLabel(s)})</option>
          ))}
        </select>
      </label>
      <label>Agreed price (RWF, optional)<input type="number" value={form.agreedPrice} onChange={(e) => setForm({ ...form, agreedPrice: e.target.value })} /></label>
      <label>Project description<textarea rows="4" required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
      <div className="actions"><button className="primary" disabled={busy}>{busy ? "Creating…" : "Create request & email invoice"}</button></div>
    </form>
  );
}

function CatalogueManager({ api, onNotice }) {
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [catForm, setCatForm] = useState(null);
  const [svcForm, setSvcForm] = useState(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const data = await api("/api/admin/catalogue");
      setCategories(data.categories || []);
    } catch (e) {
      onNotice(e.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveCategory(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        name: catForm.name,
        description: catForm.description,
        sortOrder: Number(catForm.sortOrder) || 0,
        active: catForm.active,
      };
      if (catForm.id) {
        await api(`/api/admin/categories/${catForm.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api("/api/admin/categories", { method: "POST", body: JSON.stringify(body) });
      }
      setCatForm(null);
      await load();
      onNotice("Category saved.");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteCategory(category) {
    if (!window.confirm(`Delete "${category.name}" and all of its services?`)) return;
    try {
      await api(`/api/admin/categories/${category.id}`, { method: "DELETE" });
      setCatForm(null);
      setSvcForm(null);
      await load();
      onNotice("Category deleted.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  async function saveService(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = {
        categoryId: svcForm.categoryId,
        name: svcForm.name,
        description: svcForm.description,
        price: svcForm.pricingType === "CUSTOM" ? null : Number(svcForm.price),
        pricingType: svcForm.pricingType,
        priceUnit: svcForm.priceUnit,
        deliveryDays: svcForm.deliveryDays === "" ? null : Number(svcForm.deliveryDays),
        imageUrl: svcForm.imageUrl,
        active: svcForm.active,
        sortOrder: Number(svcForm.sortOrder) || 0,
      };
      if (svcForm.id) {
        await api(`/api/admin/services/${svcForm.id}`, { method: "PATCH", body: JSON.stringify(body) });
      } else {
        await api("/api/admin/services", { method: "POST", body: JSON.stringify(body) });
      }
      setSvcForm(null);
      await load();
      onNotice("Service saved.");
    } catch (e) {
      onNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteService(service) {
    if (!window.confirm(`Delete service "${service.name}"?`)) return;
    try {
      await api(`/api/admin/services/${service.id}`, { method: "DELETE" });
      if (svcForm?.id === service.id) setSvcForm(null);
      await load();
      onNotice("Service deleted.");
    } catch (e) {
      onNotice(e.message);
    }
  }

  const formCategoryName = categories.find((c) => c.id === svcForm?.categoryId)?.name || "";

  return (
    <div className="catadmin">
      <div className="catadmin-head">
        <div>
          <h3>Service catalogue</h3>
          <p className="hint">Stored in the database. Changes appear on the public site immediately.</p>
        </div>
        <button
          className="primary"
          onClick={() => setCatForm({ id: null, name: "", description: "", sortOrder: 0, active: true })}
        >
          <Plus /> Add category
        </button>
      </div>

      {catForm && (
        <form className="box adminform" onSubmit={saveCategory}>
          <h4>{catForm.id ? "Edit category" : "New category"}</h4>
          <label>
            Name
            <input required value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} />
          </label>
          <label>
            Description
            <textarea
              value={catForm.description}
              onChange={(e) => setCatForm({ ...catForm, description: e.target.value })}
            />
          </label>
          <label>
            Sort order
            <input
              type="number"
              value={catForm.sortOrder}
              onChange={(e) => setCatForm({ ...catForm, sortOrder: e.target.value })}
            />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={catForm.active}
              onChange={(e) => setCatForm({ ...catForm, active: e.target.checked })}
            />
            <span>Visible on the public catalogue</span>
          </label>
          <div className="actions">
            <button type="button" onClick={() => setCatForm(null)}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save category"}
            </button>
          </div>
        </form>
      )}

      {svcForm && (
        <form className="box adminform" onSubmit={saveService}>
          <h4>
            {svcForm.id ? `Edit service${formCategoryName ? " — " + formCategoryName : ""}` : `New service${formCategoryName ? " in " + formCategoryName : ""}`}
          </h4>
          <label>
            Service name
            <input required value={svcForm.name} onChange={(e) => setSvcForm({ ...svcForm, name: e.target.value })} />
          </label>
          <label>
            Description
            <textarea
              value={svcForm.description}
              onChange={(e) => setSvcForm({ ...svcForm, description: e.target.value })}
            />
          </label>
          <div className="two">
            <label>
              Pricing type
              <select
                value={svcForm.pricingType}
                onChange={(e) => setSvcForm({ ...svcForm, pricingType: e.target.value })}
              >
                {["FIXED", "FROM", "MONTHLY", "SESSION", "VIDEO", "PROJECT", "CUSTOM"].map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Price (RWF)
              <input
                type="number"
                min="0"
                disabled={svcForm.pricingType === "CUSTOM"}
                value={svcForm.price}
                onChange={(e) => setSvcForm({ ...svcForm, price: e.target.value })}
              />
            </label>
          </div>
          <div className="two">
            <label>
              Price unit (optional)
              <input
                value={svcForm.priceUnit}
                onChange={(e) => setSvcForm({ ...svcForm, priceUnit: e.target.value })}
                placeholder="/month, /session…"
              />
            </label>
            <label>
              Delivery days (optional)
              <input
                type="number"
                min="0"
                value={svcForm.deliveryDays}
                onChange={(e) => setSvcForm({ ...svcForm, deliveryDays: e.target.value })}
              />
            </label>
          </div>
          <label>
            Image URL (optional)
            <input value={svcForm.imageUrl} onChange={(e) => setSvcForm({ ...svcForm, imageUrl: e.target.value })} />
          </label>
          <div className="two">
            <label>
              Sort order
              <input
                type="number"
                value={svcForm.sortOrder}
                onChange={(e) => setSvcForm({ ...svcForm, sortOrder: e.target.value })}
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={svcForm.active}
                onChange={(e) => setSvcForm({ ...svcForm, active: e.target.checked })}
              />
              <span>Available for booking</span>
            </label>
          </div>
          <div className="actions">
            <button type="button" onClick={() => setSvcForm(null)}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save service"}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p>Loading catalogue…</p>
      ) : (
        categories.map((category) => (
          <section className="box catblock" key={category.id}>
            <div className="catrow">
              <div>
                <h3>{category.name}</h3>
                <small>
                  {category.services.length} services · {category.active ? "Visible" : "Hidden"}
                </small>
              </div>
              <div className="catbtns">
                <button
                  onClick={() =>
                    setSvcForm({
                      id: null,
                      categoryId: category.id,
                      name: "",
                      description: "",
                      price: "",
                      pricingType: "FIXED",
                      priceUnit: "",
                      deliveryDays: "",
                      imageUrl: "",
                      active: true,
                      sortOrder: 0,
                    })
                  }
                >
                  <Plus size={14} /> Service
                </button>
                <button
                  onClick={() =>
                    setCatForm({
                      id: category.id,
                      name: category.name,
                      description: category.description || "",
                      sortOrder: category.sortOrder,
                      active: category.active,
                    })
                  }
                >
                  Edit
                </button>
                <button onClick={() => deleteCategory(category)}>Delete</button>
              </div>
            </div>
            {category.services.map((service) => (
              <div className="svcrow" key={service.id}>
                <div>
                  <b>{service.name}</b>
                  <small>
                    {priceLabel(service)} · {service.pricingType}
                    {service.active ? "" : " · Hidden"}
                  </small>
                </div>
                <div className="svcbtns">
                  <button
                    onClick={() =>
                      setSvcForm({
                        id: service.id,
                        categoryId: service.categoryId,
                        name: service.name,
                        description: service.description || "",
                        price: service.price ?? "",
                        pricingType: service.pricingType,
                        priceUnit: service.priceUnit || "",
                        deliveryDays: service.deliveryDays ?? "",
                        imageUrl: service.imageUrl || "",
                        active: service.active,
                        sortOrder: service.sortOrder,
                      })
                    }
                  >
                    Edit
                  </button>
                  <button onClick={() => deleteService(service)}>Delete</button>
                </div>
              </div>
            ))}
            {!category.services.length && <p className="hint">No services in this category yet.</p>}
          </section>
        ))
      )}
      {!loading && !categories.length && <p>No categories yet. Add one to get started.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
