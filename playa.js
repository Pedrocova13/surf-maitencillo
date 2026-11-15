// Mini pronóstico de las páginas de cada playa (olas-*.html): los próximos 3 días y la mejor hora de cada uno.
// Es una versión simple del cálculo de la app; el detalle completo está en la app (botón «Abrir el pronóstico completo»).
(async function () {
  const S = window.SP, el = document.getElementById("live");
  if (!S || !el) return;
  const tz = "America/Santiago", pad = n => String(n).padStart(2, "0"), fmt = v => v.toFixed(1).replace(".", ",");
  const DAYS = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  const ang = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  const card = d => ["N", "NE", "E", "SE", "S", "SO", "O", "NO"][Math.round(d / 45) % 8];
  try {
    const [m, w] = await Promise.all([
      fetch(`https://marine-api.open-meteo.com/v1/marine?latitude=${S.mlat}&longitude=${S.mlon}&hourly=wave_height,wave_direction,wave_peak_period,wave_period&timezone=${encodeURIComponent(tz)}&forecast_days=3`).then(r => r.json()),
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${S.lat}&longitude=${S.lon}&hourly=wind_speed_10m,wind_direction_10m,is_day&wind_speed_unit=kn&timezone=${encodeURIComponent(tz)}&forecast_days=3`).then(r => r.json())]);
    const mh = m.hourly, wh = w.hourly, wi = new Map(wh.time.map((t, i) => [t, i]));
    const now = new Date().toLocaleString("sv-SE", { timeZone: tz }).slice(0, 13).replace(" ", "T");
    const rows = mh.time.map((t, i) => {
      const H = mh.wave_height[i], T = mh.wave_peak_period?.[i] || mh.wave_period[i], D = mh.wave_direction[i], j = wi.get(t);
      if (H == null || T == null || j == null) return null;
      // entrada del swell a la playa y tamaño en la rompiente (Komar y Gaughan, con el ajuste del spot)
      const dd = ang(D, S.facing), f = dd <= 35 ? 1 : dd >= 115 ? 0.05 : 0.05 + 0.95 * Math.cos((dd - 35) / 80 * Math.PI / 2);
      const hb = S.calib * 0.39 * Math.pow(9.81, 0.2) * Math.pow(T * (H * f) ** 2, 0.4) * 0.925;
      const ws = wh.wind_speed_10m[j], wd = wh.wind_direction_10m[j], side = ws < 4 ? "glassy" : ang(wd, S.offshore) <= 50 ? "terral" : ang(wd, S.offshore) <= 110 ? "cruzado" : "del mar";
      let s = hb < 0.3 ? 0 : hb < 0.6 ? 1.5 : hb <= S.max ? 3 : 2;
      s += T >= 13 ? 1 : T >= 10 ? 0.5 : -0.5;
      s += side === "glassy" || side === "terral" ? 1 : side === "cruzado" ? 0 : ws < 8 ? -0.5 : -1.5;
      return { t, h: +t.slice(11, 13), d: t.slice(0, 10), hb, T, D, ws, side, s, day: wh.is_day[j] === 1 };
    }).filter(Boolean);
    const lbl = s => s >= 4.3 ? ["Muy bueno", "#8b5cf6"] : s >= 3.5 ? ["Bueno", "#22c55e"] : s >= 2.5 ? ["Regular", "#eab308"] : s >= 1.5 ? ["Malo", "#f97316"] : ["Plano o malo", "#94a3b8"];
    const cur = rows.find(r => r.t.slice(0, 13) === now) || rows[0];
    const days = [...new Set(rows.map(r => r.d))].slice(0, 3).map(d => {
      const hs = rows.filter(r => r.d === d && r.day && r.t.slice(0, 13) >= now);
      return hs.length ? hs.reduce((b, r) => r.s > b.s ? r : b, hs[0]) : null;
    }).filter(Boolean);
    const rng = r => r.hb < 0.2 ? "plano" : `${fmt(r.hb * 0.86)}–${fmt(r.hb * 1.13)} m`;
    const dayName = d => { const t = new Date(d + "T12:00"), today = now.slice(0, 10); return d === today ? "Hoy" : DAYS[t.getDay()]; };
    const best = days.reduce((b, r) => !b || r.s > b.s ? r : b, null);
    el.innerHTML = `<p class="now"><b>Ahora:</b> ${rng(cur)} en la rompiente (aprox.) · swell del ${card(cur.D)} de ${Math.round(cur.T)} s · viento ${Math.round(cur.ws)} kn ${cur.side}</p>` +
      `<div class="days">${days.map(r => { const [k, c] = lbl(r.s);
        return `<div class="day" style="--c:${c}"><b>${dayName(r.d)}</b><span>Mejor hora: <b>${pad(r.h)}:00</b></span><span>${rng(r)} · ${k}</span><small>${Math.round(r.T)} s · viento ${Math.round(r.ws)} kn ${r.side}</small></div>`; }).join("")}</div>`;
    const cta = document.getElementById("cta");
    if (cta && best) cta.href = `/#ir=${S.key},${best.t.slice(0, 13)}`;
  } catch {
    el.innerHTML = `<p class="now">No se pudo cargar el pronóstico ahora. Ábrelo en la app con el botón de abajo.</p>`;
  }
})();
