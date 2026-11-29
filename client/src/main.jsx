import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowRight, LogOut, Mail, FileText, Plus, ExternalLink } from "lucide-react";
import "./style.css";

// Same-origin "/api" works in production on Vercel and in local dev through the
// Vite proxy. Set VITE_API_URL only if the API lives on a different domain.
const API = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const SESSION_KEY = "nb_token";
const DEVICE_KEY = "nb_device";

const money = (n) => (n === 0 ? "Custom quotation" : Number(n).toLocaleString("en-US") + " RWF");
const priceLabel = (x) => (x.price ? money(x.price) : x.unit || "Custom quotation");
const pretty = (s) =>
  (s || "").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const group = (cat) => cat.reduce((acc, item) => ((acc[item.group] ??= []).push(item), acc), {});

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
    fetch(API + "/api/catalogue")
      .then((r) => r.json())
      .then(setCat)
      .catch(() => setNotice("Unable to load the service catalogue. Check the API URL."));
  }, []);

  // BenixPay sends the customer back here after checkout. The signed webhook
  // updates the payment in the database, so poll briefly until it lands.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("payment") === "success") {
      setPendingPayment(true);
      setNotice("Payment completed. Confirming with BenixPay…");
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (!pendingPayment || !user) return;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      await loadWorkspace(user);
      if (tries >= 6) {
        clearInterval(timer);
        setPendingPayment(false);
      }
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPayment, user]);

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

      {notice && (
        <div className="notice" onClick={() => setNotice("")}>
          {notice}　×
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
          {Object.entries(group(cat)).map(([name, items], i) => (
            <article key={name}>
              <label>0{i + 1}</label>
              <h3>{name}</h3>
              {items.slice(0, 4).map((it) => (
                <p className="price" key={it.name}>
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
      <button type="button" className="link" onClick={() => onMode("reset")}>
        Forgot password, or first time setting one?
      </button>
      <button type="button" className="link" onClick={() => onMode("register")}>
        New here? Create an account
      </button>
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
  const [groupName, setGroupName] = useState("");
  const [service, setService] = useState(null);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);
  const groups = Object.keys(group(cat));

  async function submit() {
    if (!api) {
      setStep(4);
      return;
    }
    setBusy(true);
    try {
      await api("/api/requests", {
        method: "POST",
        body: JSON.stringify({
          serviceGroup: groupName,
          serviceName: service.name,
          cataloguePrice: service.price,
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
          serviceGroup: groupName,
          serviceName: service.name,
          cataloguePrice: service.price,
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
            {!groups.length && (
              <p className="hint">Services are unavailable right now. Please refresh or try again shortly.</p>
            )}
            <select
              value={groupName}
              onChange={(e) => {
                setGroupName(e.target.value);
                setService(null);
              }}
            >
              <option value="">Select category</option>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            {groupName && (
              <div className="choices">
                {group(cat)[groupName].map((x) => (
                  <button key={x.name} className={service?.name === x.name ? "chosen" : ""} onClick={() => setService(x)}>
                    <b>{x.name}</b>
                    <strong>{priceLabel(x)}</strong>
                    <small>{x.unit || "Catalogue rate"}</small>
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
              {groupName} · <b>{service?.name}</b> ·{" "}
              {priceLabel(service || { price: 0, unit: "Custom quotation" })}
            </div>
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
              <b>Category:</b> {groupName}
            </p>
            <p>
              <b>Service:</b> {service?.name}
            </p>
            <p>
              <b>Catalogue price:</b> {priceLabel(service || { price: 0, unit: "Custom quotation" })}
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
              disabled={(step === 1 && !service) || (step === 2 && brief.trim().length < 10) || busy}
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

function Dashboard({ admin, requests, summary, api, refresh, onNotice, onBook }) {
  const [selected, setSelected] = useState(null);
  const [proposed, setProposed] = useState("");
  const [reason, setReason] = useState("");
  const [edit, setEdit] = useState({});
  const [phone, setPhone] = useState(localStorage.getItem("nb_phone") || "");
  const [paying, setPaying] = useState(false);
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
    try {
      await api(`/api/admin/requests/${current.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...edit,
          agreedPrice: edit.agreedPrice === "" ? undefined : Number(edit.agreedPrice),
        }),
      });
      await refresh();
      onNotice("Service updated and client notified.");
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
                {current.payments?.[0] && (
                  <p>
                    Payment: <b>{pretty(current.payments[0].status)}</b> · {money(current.payments[0].amount)}
                  </p>
                )}
              </div>
              <h4>Project brief</h4>
              <p>{current.description}</p>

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
                            <p className="hint">A payment is pending. Complete the BenixPay page or start again.</p>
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
                  <button className="primary" onClick={save}>
                    Save update & notify client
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
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
