      import React, { useState, useEffect, useRef } from 'react';
import { 
  ShieldAlert, Bug, Activity, Radio, Eye, UploadCloud, 
  Download, Film, Cpu, Terminal, ArrowRight, CheckCircle2,
  Layers, Zap, BarChart3, ChevronLeft, X, RefreshCw, History, Volume2, Trash2
} from 'lucide-react';
import heroImg from './assets/aiforpestcontrol.webp';

export default function App() {
  const [currentPage, setCurrentPage] = useState('landing'); // 'landing' | 'console'
  const [detections, setDetections] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [historyRecords, setHistoryRecords] = useState([]);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState(new Set());
  const [isHistorySelectionMode, setIsHistorySelectionMode] = useState(false);
  const [isDeletingHistory, setIsDeletingHistory] = useState(false);
  const [isHistoryVisible, setIsHistoryVisible] = useState(false);
  const [isRefreshingDetections, setIsRefreshingDetections] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [stats, setStats] = useState({ total_pests_logged: 0, species_breakdown: [] });
  const [isConnected, setIsConnected] = useState(false);
  const [emailAlertsConfigured, setEmailAlertsConfigured] = useState(null);
  const [emailDeliveryError, setEmailDeliveryError] = useState(false);
  const [isTestingEmail, setIsTestingEmail] = useState(false);
  const [emailTestResult, setEmailTestResult] = useState(null);
  const [isAlertSoundEnabled, setIsAlertSoundEnabled] = useState(false);
  
  // Console state
  const [activeTab, setActiveTab] = useState('video');
  const [isProcessing, setIsProcessing] = useState(false);
  const [videoResult, setVideoResult] = useState(null);
  const [imageResult, setImageResult] = useState(null);
  const [imagePestCount, setImagePestCount] = useState(null);
  const [consoleLog, setConsoleLog] = useState([
    'System ready. Neural weights loaded on GPU (CUDA:0).',
    'ByteTrack association module initialized.'
  ]);

  const fileInputRef = useRef(null);
  const alertSoundRef = useRef(null);
  const alertSoundEnabledRef = useRef(false);
  const nextAlertId = useRef(0);
  const alertTimeouts = useRef(new Map());
  const totalSpeciesDetections = stats.species_breakdown.reduce(
    (total, item) => total + item.count,
    0
  );

  const dismissAlert = (alertId) => {
    const timeoutId = alertTimeouts.current.get(alertId);
    if (timeoutId) {
      window.clearTimeout(timeoutId);
      alertTimeouts.current.delete(alertId);
    }
    setAlerts((prev) => prev.filter((alert) => alert.id !== alertId));
  };

  const appendLog = (msg) => {
    setConsoleLog((prev) => [...prev.slice(-6), `[${new Date().toLocaleTimeString()}] ${msg}`]);
  };

  const toggleAlertSound = async () => {
    const sound = alertSoundRef.current;
    if (!sound) return;

    if (alertSoundEnabledRef.current) {
      alertSoundEnabledRef.current = false;
      sound.pause();
      sound.currentTime = 0;
      setIsAlertSoundEnabled(false);
      return;
    }

    try {
      sound.currentTime = 0;
      await sound.play();
      alertSoundEnabledRef.current = true;
      setIsAlertSoundEnabled(true);
    } catch (err) {
      console.error('Could not play the pest alert sound:', err);
    }
  };

  const fetchStats = () => {
    fetch('/api/stats')
      .then(res => res.json())
      .then(data => setStats(data))
      .catch(err => console.error(err));

    fetch('/api/detections?limit=15')
      .then(res => res.json())
      .then(data => setDetections(data))
      .catch(err => console.error(err));
  };

  const testEmailAlerts = async () => {
    setIsTestingEmail(true);
    setEmailTestResult(null);
    try {
      const res = await fetch('/api/alerts/test-email', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || `Test email failed (${res.status})`);
      }
      setEmailDeliveryError(false);
      setEmailTestResult({ success: true, message: `Test email sent to ${data.recipient}.` });
    } catch (err) {
      setEmailDeliveryError(true);
      setEmailTestResult({ success: false, message: err.message || 'Could not send test email.' });
    } finally {
      setIsTestingEmail(false);
    }
  };

  const loadDetectionHistory = async () => {
    try {
      const res = await fetch('/api/detections/history?limit=100');
      if (!res.ok) throw new Error(`Could not load detection history (${res.status})`);
      setHistoryRecords(await res.json());
      setSelectedHistoryIds(new Set());
      setHistoryError('');
    } catch (err) {
      setHistoryError(err.message || 'Could not load detection history.');
    }
  };

  const toggleHistorySelection = (historyId) => {
    setSelectedHistoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(historyId)) next.delete(historyId);
      else next.add(historyId);
      return next;
    });
  };

  const toggleAllHistorySelection = () => {
    const allSelected = historyRecords.length > 0
      && historyRecords.every((record) => selectedHistoryIds.has(record.history_id));
    setSelectedHistoryIds(allSelected
      ? new Set()
      : new Set(historyRecords.map((record) => record.history_id)));
  };

  const deleteSelectedHistory = async () => {
    const historyIds = [...selectedHistoryIds];
    if (historyIds.length === 0) return;
    if (!window.confirm(`Permanently delete ${historyIds.length} selected history record${historyIds.length === 1 ? '' : 's'}?`)) return;

    setIsDeletingHistory(true);
    setHistoryError('');
    try {
      const res = await fetch('/api/detections/history', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(historyIds),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Could not delete selected history (${res.status})`);
      setHistoryRecords((prev) => prev.filter((record) => !selectedHistoryIds.has(record.history_id)));
      setSelectedHistoryIds(new Set());
      setIsHistorySelectionMode(false);
    } catch (err) {
      setHistoryError(err.message || 'Could not delete selected history.');
    } finally {
      setIsDeletingHistory(false);
    }
  };

  const archiveAndRefreshDetections = async () => {
    if (!window.confirm('Archive all current detections to History, then clear the live list?')) return;

    setIsRefreshingDetections(true);
    setHistoryError('');
    try {
      const res = await fetch('/api/detections/archive-and-clear', {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Could not refresh detections (${res.status})`);
      setDetections([]);
      setStats({ total_pests_logged: 0, species_breakdown: [] });
      fetchStats();
      await loadDetectionHistory();
      setIsHistoryVisible(true);
      appendLog(`Archived ${data.archived_count} detections; live list cleared.`);
    } catch (err) {
      setHistoryError(err.message || 'Could not archive detections.');
    } finally {
      setIsRefreshingDetections(false);
    }
  };

  useEffect(() => {
    alertSoundRef.current = new Audio('/pest-alert.mp3');
    alertSoundRef.current.preload = 'auto';

    fetchStats();

    const refreshEmailAlertStatus = () => fetch('/api/health')
      .then(res => {
        if (!res.ok) throw new Error(`Backend health check failed (${res.status})`);
        return res.json();
      })
      .then(data => {
        setEmailAlertsConfigured(data.email_alerts_configured === true);
        setEmailDeliveryError(Boolean(data.email_alerts?.last_error));
      })
      .catch(err => console.error('Could not check email alert status:', err));
    refreshEmailAlertStatus();
    const emailStatusInterval = window.setInterval(refreshEmailAlertStatus, 15000);

    const socketUrl = new URL('/ws/telemetry', window.location.href);
    socketUrl.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(socketUrl.href);
    ws.onopen = () => setIsConnected(true);
    ws.onclose = () => setIsConnected(false);

    ws.onmessage = (event) => {
      const incoming = JSON.parse(event.data);
      setDetections(prev => [incoming, ...prev.slice(0, 19)]);
      const alertId = ++nextAlertId.current;
      setAlerts((prev) => [...prev, { ...incoming, id: alertId }]);
      if (alertSoundEnabledRef.current && alertSoundRef.current) {
        alertSoundRef.current.currentTime = 0;
        alertSoundRef.current.play().catch((err) => {
          console.error('Could not play the pest alert sound:', err);
        });
      }
      alertTimeouts.current.set(
        alertId,
        window.setTimeout(() => dismissAlert(alertId), 8000)
      );
      fetchStats();
      appendLog(`Telemetry Event: #${incoming.track_id} ${incoming.pest_type} detected`);
    };

    return () => {
      ws.close();
      window.clearInterval(emailStatusInterval);
    };
  }, []);

  useEffect(() => () => {
    alertTimeouts.current.forEach((timeoutId) => window.clearTimeout(timeoutId));
    alertTimeouts.current.clear();
  }, []);

  const alertToasts = (
    <div className="fixed top-4 right-4 z-50 flex max-h-[calc(100vh-2rem)] w-[min(24rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto">
      {alerts.map((alert) => (
        <div
          key={alert.id}
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-slate-900/95 p-4 shadow-xl shadow-black/30 backdrop-blur"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-mono uppercase tracking-widest text-amber-400">Live pest alert</p>
            <p className="mt-1 text-sm font-semibold text-white">
              {alert.pest_type || 'Unknown pest'} detected
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Track #{alert.track_id ?? '--'}
              {typeof alert.confidence === 'number'
                ? ` · ${(alert.confidence * 100).toFixed(1)}% confidence`
                : ''}
              {alert.sensor_id ? ` · ${alert.sensor_id}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={() => dismissAlert(alert.id)}
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            aria-label="Dismiss pest alert"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    setIsProcessing(true);
    const formData = new FormData();
    formData.append('file', file);

    if (activeTab === 'video') {
      appendLog(`Uploading video payload: ${file.name}...`);
      setVideoResult(null);

      try {
        const res = await fetch('/api/analyze/video', {
          method: 'POST',
          body: formData,
        });
        if (!res.ok) {
          const error = await res.json();
          throw new Error(error.detail || `Video analysis failed (${res.status})`);
        }
        const data = await res.json();
        setVideoResult(data);
        appendLog(`Video tracking completed. ${data.unique_pests} unique pests registered.`);
        fetchStats();
      } catch (err) {
        appendLog(`Video inference failed: ${err}`);
      } finally {
        setIsProcessing(false);
      }
    } else {
      appendLog(`Evaluating crop image: ${file.name}...`);
      setImageResult(null);

      try {
        const res = await fetch('/api/analyze/image', {
          method: 'POST',
          body: formData,
        });
        const count = res.headers.get('X-Detections-Count') || 0;
        setImagePestCount(count);
        const blob = await res.blob();
        setImageResult(URL.createObjectURL(blob));
        appendLog(`Image scan complete. ${count} insect targets localized.`);
        fetchStats();
      } catch (err) {
        appendLog(`Image inference failed: ${err}`);
      } finally {
        setIsProcessing(false);
      }
    }
  };

  // ==========================================
  // PAGE 1: FRONT / LANDING PAGE
  // ==========================================
  if (currentPage === 'landing') {
    return (
      <div className="min-h-screen bg-[#070b14] text-slate-100 font-sans selection:bg-emerald-500 selection:text-black">
        {alertToasts}
        {/* Navigation Bar */}
        <nav className="max-w-7xl mx-auto px-6 py-6 flex justify-between items-center border-b border-slate-800/60">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
              <Bug className="w-6 h-6" />
            </div>
            <span className="font-bold text-lg tracking-tight text-white">
              AgriVision <span className="text-emerald-400 font-mono text-sm">AI</span>
            </span>
          </div>

          <div className="flex items-center gap-4">
            <div className="hidden sm:flex items-center gap-2 bg-slate-900 border border-slate-800 px-3.5 py-1.5 rounded-full text-xs font-mono">
              <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-rose-500'}`} />
              <span className="text-slate-300">{isConnected ? 'System Ready' : 'Broker Disconnected'}</span>
            </div>
            <button
              onClick={() => setCurrentPage('console')}
              className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold px-4 py-2 rounded-xl text-xs flex items-center gap-2 transition shadow-lg shadow-emerald-500/20 cursor-pointer"
            >
              Open Console <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </nav>

        {/* Hero Section */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-20 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-3.5 py-1.5 rounded-full text-xs font-mono">
              <Zap className="w-3.5 h-3.5" /> Next-Gen Autonomous Bio-Security
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-white leading-tight">
              Precision Pest Detection with <span className="text-emerald-400 underline decoration-emerald-500/40">Edge Vision</span>
            </h1>

            <p className="text-slate-400 text-base sm:text-lg leading-relaxed max-w-2xl">
              An intelligent edge-to-cloud agricultural surveillance system integrating an optimized 
              YOLO model with ByteTrack spatio-temporal identification, real-time HiveMQ IoT telemetry, 
              and automated threat intelligence.
            </p>

            <div className="flex flex-wrap gap-4 pt-2">
              <button
                onClick={() => setCurrentPage('console')}
                className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-6 py-3.5 rounded-xl text-sm flex items-center gap-2.5 transition shadow-lg shadow-emerald-500/25 cursor-pointer"
              >
                Launch Surveillance Console <ArrowRight className="w-4 h-4" />
              </button>
              
            </div>

            {/* Highlights Grid */}
            <div className="grid grid-cols-3 gap-4 pt-6 border-t border-slate-800/80 max-w-lg">
              <div>
                <div className="text-2xl font-bold font-mono text-white">52.9%</div>
                <div className="text-xs text-slate-500 mt-0.5">mAP50 Accuracy</div>
              </div>
              <div>
                <div className="text-2xl font-bold font-mono text-emerald-400">&lt;15ms</div>
                <div className="text-xs text-slate-500 mt-0.5">RTX 3050 Latency</div>
              </div>
              <div>
                <div className="text-2xl font-bold font-mono text-indigo-400">10 Pests</div>
                <div className="text-xs text-slate-500 mt-0.5">Field Classes</div>
              </div>
            </div>
          </div>

          {/* Hero Visual Container */}
          <div className="lg:col-span-5 relative">
            <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500 to-indigo-600 rounded-3xl blur-xl opacity-20"></div>
            <div className="relative rounded-2xl overflow-hidden border border-slate-800/80 bg-slate-900 shadow-2xl">
              <img
                src={heroImg}
                alt="AI Pest Control Sentinel"
                className="w-full h-[420px] object-cover hover:scale-105 transition-transform duration-700"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-transparent to-transparent"></div>
              <div className="absolute bottom-4 left-4 right-4 bg-slate-900/90 border border-slate-800/90 backdrop-blur-md rounded-xl p-3.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping"></span>
                  <span className="text-slate-200 font-mono font-medium">Field Sentinel Node #01</span>
                </div>
                <span className="text-emerald-400 font-mono text-[11px] bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/30">
                  ByteTrack Active
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Feature Matrix */}
        <section className="max-w-7xl mx-auto px-6 py-16 border-t border-slate-800/80">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-slate-900/40 border border-slate-800 p-6 rounded-2xl space-y-3">
              <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-400 w-fit">
                <Layers className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-white text-base">ByteTrack Spatial Association</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Prevents double-counting moving insects across field frames with unique Kalman-filter track persistence.
              </p>
            </div>

            <div className="bg-slate-900/40 border border-slate-800 p-6 rounded-2xl space-y-3">
              <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-400 w-fit">
                <Radio className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-white text-base">HiveMQ IoT Telemetry</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Asynchronous pub/sub architecture dispatching lightweight JSON packets across distributed farm sentinels.
              </p>
            </div>

            <div className="bg-slate-900/40 border border-slate-800 p-6 rounded-2xl space-y-3">
              <div className="p-2.5 rounded-xl bg-amber-500/10 text-amber-400 w-fit">
                <BarChart3 className="w-5 h-5" />
              </div>
              <h3 className="font-bold text-white text-base">Async SQLite Surveillance Store</h3>
              <p className="text-xs text-slate-400 leading-relaxed">
                Persistent audit trail with real-time species aggregation, threat severity alerts, and one-click CSV export.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  // ==========================================
  // PAGE 2: COMMAND CONSOLE / DASHBOARD
  // ==========================================
  return (
    <div className="min-h-screen bg-[#0a0f1d] text-slate-100 p-6 md:p-10 font-sans space-y-8">
      {alertToasts}

      {/* Top Banner */}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center pb-6 border-b border-slate-800/80 gap-4">
        <div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setCurrentPage('landing')}
              className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
              title="Return to Home"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
              <Bug className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2">
                Agritech Surveillance Command
                <span className="text-[11px] font-mono uppercase px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                  RTX 3050 CUDA
                </span>
              </h1>
              <p className="text-slate-400 text-xs mt-0.5">
                Autonomous Pest Identification, ByteTrack Counting & Telemetry Stream
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={toggleAlertSound}
            aria-pressed={isAlertSoundEnabled}
            aria-label={isAlertSoundEnabled ? 'Disable alert sound' : 'Enable alert sound'}
            className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
              isAlertSoundEnabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5" />
            {isAlertSoundEnabled ? 'Disable alert sound' : 'Enable alert sound'}
          </button>
          <div className="flex items-center gap-2.5 bg-slate-900 border border-slate-800 px-3.5 py-2 rounded-lg text-xs">
            <span className={`w-2.5 h-2.5 rounded-full ${isConnected ? 'bg-emerald-400 shadow-[0_0_8px_#10b981]' : 'bg-rose-500'}`} />
            <span className="font-mono text-slate-300">
              {isConnected ? 'HiveMQ Link Online' : 'Offline'}
            </span>
          </div>
          <div className="flex items-center gap-2.5 bg-slate-900 border border-slate-800 px-3.5 py-2 rounded-lg text-xs">
            <span className={`w-2.5 h-2.5 rounded-full ${emailAlertsConfigured === null ? 'bg-amber-400' : emailAlertsConfigured && !emailDeliveryError ? 'bg-emerald-400 shadow-[0_0_8px_#10b981]' : 'bg-rose-500'}`} />
            <span className="font-mono text-slate-300">
              {emailAlertsConfigured === null
                ? 'Checking email'
                : emailAlertsConfigured
                  ? emailDeliveryError
                    ? 'Email delivery failed'
                    : 'Email alerts configured'
                  : 'Email alerts need setup'}
            </span>
          </div>
          <button
            type="button"
            onClick={testEmailAlerts}
            disabled={!emailAlertsConfigured || isTestingEmail}
            className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3.5 py-2 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isTestingEmail ? 'Sending test...' : 'Send test email'}
          </button>
        </div>
        {emailTestResult && (
          <p
            role={emailTestResult.success ? 'status' : 'alert'}
            className={`text-xs ${emailTestResult.success ? 'text-emerald-400' : 'text-rose-400'}`}
          >
            {emailTestResult.message}
          </p>
        )}
      </header>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
          <div className="flex items-center justify-between text-slate-400 text-xs uppercase tracking-wider font-mono">
            <span>Total Unique Pests Logged</span>
            <Activity className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-4xl font-extrabold mt-3 font-mono text-white">
            {stats.total_pests_logged}
          </div>
        </div>

        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
          <div className="flex items-center justify-between text-slate-400 text-xs uppercase tracking-wider font-mono">
            <span>Active Camera Sentinels</span>
            <Radio className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-4xl font-extrabold mt-3 font-mono text-emerald-400">
            1 Node
          </div>
        </div>

        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
          <div className="flex items-center justify-between text-slate-400 text-xs uppercase tracking-wider font-mono">
            <span>Threat Severity</span>
            <ShieldAlert className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-4xl font-extrabold mt-3 font-mono text-amber-400">
            {stats.total_pests_logged > 15 ? 'HIGH' : 'NORMAL'}
          </div>
        </div>
      </div>

      {/* LAUNCH CONSOLE */}
      <section className="bg-slate-900/70 border border-slate-800/80 rounded-2xl p-6 md:p-8 backdrop-blur shadow-xl space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Cpu className="w-5 h-5 text-indigo-400" />
              Vision Launch Console
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Trigger deep learning inference and ByteTrack spatio-temporal tracking on uploaded media
            </p>
          </div>

          <div className="flex items-center bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs font-medium">
            <button
              onClick={() => setActiveTab('video')}
              className={`px-4 py-2 rounded-lg flex items-center gap-2 transition cursor-pointer ${
                activeTab === 'video' ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              Video Analytics
            </button>
            <button
              onClick={() => setActiveTab('image')}
              className={`px-4 py-2 rounded-lg flex items-center gap-2 transition cursor-pointer ${
                activeTab === 'image' ? 'bg-indigo-600 text-white shadow-md' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Image Diagnostics
            </button>
          </div>
        </div>

        {/* Upload Dropzone */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1 space-y-4">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileUpload}
              accept={activeTab === 'video' ? 'video/*' : 'image/*'}
              className="hidden"
            />
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-slate-800 hover:border-indigo-500/50 bg-slate-950/40 hover:bg-slate-950 p-8 rounded-xl flex flex-col items-center justify-center text-center cursor-pointer transition group"
            >
              <div className="p-4 rounded-full bg-slate-900 group-hover:bg-indigo-600/10 text-slate-400 group-hover:text-indigo-400 transition mb-3">
                <UploadCloud className="w-8 h-8" />
              </div>
              <p className="text-sm font-semibold text-slate-200">
                {isProcessing ? 'Processing Neural Model...' : `Upload ${activeTab === 'video' ? 'Field Video' : 'Crop Image'}`}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {activeTab === 'video' ? 'Supports .mp4, .mov (Full ByteTrack)' : 'Supports .jpg, .png, .jpeg'}
              </p>
            </div>

            {/* Micro Terminal Output */}
            <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 font-mono text-[11px] text-slate-400 space-y-1.5">
              <div className="text-slate-500 flex items-center gap-2 pb-1 border-b border-slate-900 uppercase tracking-widest text-[9px]">
                <Terminal className="w-3 h-3 text-emerald-500" /> Console Output
              </div>
              {consoleLog.map((log, i) => (
                <div key={i} className="leading-tight text-slate-300">{log}</div>
              ))}
            </div>
          </div>

          {/* Results / Screen View */}
          <div className="lg:col-span-2 bg-slate-950 rounded-xl border border-slate-800 flex items-center justify-center min-h-[300px] overflow-hidden p-3">
            {isProcessing ? (
              <div className="flex flex-col items-center gap-3">
                <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                <span className="text-xs text-slate-400 font-mono">Running model inference & spatial tracking...</span>
              </div>
            ) : activeTab === 'video' && videoResult ? (
              <div className="w-full space-y-3">
                <video src={videoResult.video_url} controls className="w-full max-h-[380px] rounded-lg bg-black" />
                <div className="flex items-center justify-between text-xs text-slate-400 px-2 font-mono">
                  <span>Unique Tracked Pests: <strong className="text-emerald-400">{videoResult.unique_pests}</strong></span>
                  <span>Species: <strong className="text-indigo-400">{videoResult.species_found.join(', ') || 'None'}</strong></span>
                </div>
              </div>
            ) : activeTab === 'image' && imageResult ? (
              <div className="w-full space-y-3 flex flex-col items-center">
                <img src={imageResult} alt="Analyzed" className="max-h-[360px] rounded-lg object-contain" />
                <div className="text-xs font-mono text-emerald-400">
                  Target Bounding Boxes Rendered: {imagePestCount}
                </div>
              </div>
            ) : (
              <div className="text-center text-slate-600 font-mono text-xs">
                Launch Console Idle. Select or drag media on the left to initiate model pipeline.
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Telemetry Stream & Species Distribution */}
      <div className="space-y-6">
        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Radio className="w-4 h-4 text-emerald-400" />
              Live Ingest Stream (MQTT Telemetry)
            </h2>
            <div className="flex flex-wrap gap-2">
              <a
                href="/api/export/csv"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" />
                Export telemetry CSV
              </a>
              <button
                type="button"
                onClick={archiveAndRefreshDetections}
                disabled={isRefreshingDetections}
                className="inline-flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshingDetections ? 'animate-spin' : ''}`} />
                {isRefreshingDetections ? 'Clearing...' : 'Clear data'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextVisible = !isHistoryVisible;
                  setIsHistoryVisible(nextVisible);
                  if (nextVisible) loadDetectionHistory();
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/20"
              >
                <History className="h-3.5 w-3.5" />
                {isHistoryVisible ? 'Hide history' : 'View history'}
              </button>
            </div>
          </div>
          {historyError && <p role="alert" className="mb-3 text-xs text-rose-400">{historyError}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="uppercase bg-slate-950/80 text-slate-500 border-b border-slate-800 font-mono">
                <tr>
                  <th className="px-4 py-3">Track ID</th>
                  <th className="px-4 py-3">Species</th>
                  <th className="px-4 py-3">Confidence</th>
                  <th className="px-4 py-3">Node</th>
                  <th className="px-4 py-3">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {detections.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="text-center py-8 text-slate-600 font-sans">
                      Awaiting edge sensor packets...
                    </td>
                  </tr>
                ) : (
                  detections.map((det, index) => (
                    <tr key={index} className="hover:bg-slate-800/30 transition-colors">
                      <td className="px-4 py-3 text-indigo-400 font-bold">#{det.track_id}</td>
                      <td className="px-4 py-3 font-sans">
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-950/80 text-emerald-300 border border-emerald-800/50">
                          {det.pest_type}
                        </span>
                      </td>
                      <td className="px-4 py-3">{det.confidence ? `${(det.confidence * 100).toFixed(1)}%` : '--'}</td>
                      <td className="px-4 py-3 text-slate-400">{det.sensor_id || 'cam_node_01'}</td>
                      <td className="px-4 py-3 text-slate-500">
                        {det.timestamp ? new Date(det.timestamp * 1000).toLocaleTimeString() : 'Just now'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {isHistoryVisible && (
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="flex items-center gap-2 text-base font-semibold text-white">
                <History className="h-4 w-4 text-indigo-400" />
                Detection History
              </h2>
              <a
                href="/api/export/history.csv"
                className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 sm:self-auto"
              >
                <Download className="h-3.5 w-3.5" />
                Export history CSV
              </a>
              {isHistorySelectionMode ? (
                <>
                  <button
                    type="button"
                    onClick={deleteSelectedHistory}
                    disabled={selectedHistoryIds.size === 0 || isDeletingHistory}
                    className="inline-flex items-center gap-2 self-start rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50 sm:self-auto"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {isDeletingHistory ? 'Deleting...' : `Delete${selectedHistoryIds.size ? ` (${selectedHistoryIds.size})` : ''}`}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedHistoryIds(new Set());
                      setIsHistorySelectionMode(false);
                    }}
                    disabled={isDeletingHistory}
                    className="inline-flex items-center self-start rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50 sm:self-auto"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setIsHistorySelectionMode(true)}
                  disabled={historyRecords.length === 0}
                  className="inline-flex items-center gap-2 self-start rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50 sm:self-auto"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="uppercase bg-slate-950/80 text-slate-500 border-b border-slate-800 font-mono">
                  <tr>
                    {isHistorySelectionMode && (
                      <th className="px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label="Select all visible history records"
                          checked={historyRecords.length > 0
                            && historyRecords.every((record) => selectedHistoryIds.has(record.history_id))}
                          onChange={toggleAllHistorySelection}
                          disabled={historyRecords.length === 0 || isDeletingHistory}
                          className="h-4 w-4 accent-indigo-500"
                        />
                      </th>
                    )}
                    <th className="px-4 py-3">Track ID</th>
                    <th className="px-4 py-3">Species</th>
                    <th className="px-4 py-3">Confidence</th>
                    <th className="px-4 py-3">Node</th>
                    <th className="px-4 py-3">Detected</th>
                    <th className="px-4 py-3">Archived</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono">
                  {historyRecords.length === 0 ? (
                    <tr>
                      <td colSpan={isHistorySelectionMode ? 7 : 6} className="py-8 text-center font-sans text-slate-600">
                        No archived detections yet.
                      </td>
                    </tr>
                  ) : historyRecords.map((record) => (
                    <tr key={record.history_id}>
                      {isHistorySelectionMode && (
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            aria-label={`Select history record ${record.history_id}`}
                            checked={selectedHistoryIds.has(record.history_id)}
                            onChange={() => toggleHistorySelection(record.history_id)}
                            disabled={isDeletingHistory}
                            className="h-4 w-4 accent-indigo-500"
                          />
                        </td>
                      )}
                      <td className="px-4 py-3 text-indigo-400 font-bold">#{record.track_id}</td>
                      <td className="px-4 py-3 font-sans capitalize">{record.pest_type}</td>
                      <td className="px-4 py-3">{record.confidence ? `${(record.confidence * 100).toFixed(1)}%` : '--'}</td>
                      <td className="px-4 py-3 text-slate-400">{record.sensor_id || 'cam_node_01'}</td>
                      <td className="px-4 py-3 text-slate-500">
                        {record.timestamp ? new Date(record.timestamp * 1000).toLocaleString() : '--'}
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {record.archived_at ? new Date(record.archived_at * 1000).toLocaleString() : '--'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {historyRecords.length === 100 && (
                <p className="mt-3 text-[11px] text-slate-500">Showing the 100 most recently archived records.</p>
              )}
            </div>
          </div>
        )}

        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-6 backdrop-blur">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Eye className="w-4 h-4 text-indigo-400" />
            Pest Activity by Species
          </h2>
          <p className="mt-2 mb-4 text-[11px] leading-relaxed text-slate-500">
            Detection counts indicate pest activity, not the percentage of crop damaged.
          </p>
          <div className="overflow-x-auto">
            {stats.species_breakdown.length === 0 ? (
              <p className="text-xs text-slate-500 font-mono">No current detections.</p>
            ) : (
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="uppercase bg-slate-950/80 text-slate-500 border-b border-slate-800 font-mono">
                  <tr>
                    <th className="px-3 py-2">Pest species</th>
                    <th className="px-3 py-2 text-right">Detections</th>
                    <th className="px-3 py-2 text-right">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 font-mono">
                  {stats.species_breakdown.map((item) => (
                    <tr key={item.pest_type}>
                      <td className="px-3 py-2 font-sans capitalize">{item.pest_type}</td>
                      <td className="px-3 py-2 text-right">{item.count}</td>
                      <td className="px-3 py-2 text-right">
                        {totalSpeciesDetections
                          ? `${((item.count / totalSpeciesDetections) * 100).toFixed(1)}%`
                          : '0.0%'}
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t border-slate-700 font-semibold text-white">
                    <td className="px-3 py-2">Total detections</td>
                    <td className="px-3 py-2 text-right">{totalSpeciesDetections}</td>
                    <td className="px-3 py-2 text-right">{totalSpeciesDetections ? '100.0%' : '0.0%'}</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
