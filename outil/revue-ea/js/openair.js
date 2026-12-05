/* CLAUDE-BRIEFING — lecture d'un fichier OpenAir (contours des SUP AIP connus).
   Reconnaît : AC AN AH AL AY, DP, V X=, V D=, DC, DB, DA. Les commentaires (*) avant une zone servent à la rattacher. */
window.OPENAIR = (() => {
  "use strict";
  const NM_M = 1852;

  const COORD = /(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([NS])\s*,?\s*(\d{1,3}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*([EW])/i;
  function coord(s) {
    const m = String(s).match(COORD);
    if (!m) return null;
    let lat = +m[1] + +m[2] / 60 + (+m[3] || 0) / 3600; if (/S/i.test(m[4])) lat = -lat;
    let lon = +m[5] + +m[6] / 60 + (+m[7] || 0) / 3600; if (/W/i.test(m[8])) lon = -lon;
    return [lat, lon];
  }
  function coords(s) {
    const out = [], rx = new RegExp(COORD.source, "gi");
    let m;
    while ((m = rx.exec(s))) out.push(coord(m[0]));
    return out;
  }

  // Projection locale autour du centre, en mètres
  function toXY(c, p) {
    const k = 111320, kx = k * Math.cos(c[0] * Math.PI / 180);
    return [(p[1] - c[1]) * kx, (p[0] - c[0]) * k];
  }
  function fromXY(c, x, y) {
    const k = 111320, kx = k * Math.cos(c[0] * Math.PI / 180);
    return [c[0] + y / k, c[1] + x / kx];
  }
  function circle(c, rM, steps = 48) {
    const pts = [];
    for (let i = 0; i <= steps; i++) { const a = 2 * Math.PI * i / steps; pts.push(fromXY(c, rM * Math.cos(a), rM * Math.sin(a))); }
    return pts;
  }
  // Arc de a0 à a1 (radians, sens trigonométrique dans le plan x/y) ; dir "+" = horaire en OpenAir
  function arc(c, rM, a0, a1, dir) {
    const cw = dir !== "-";
    let d = a1 - a0;
    if (cw) { while (d > 0) d -= 2 * Math.PI; } else { while (d < 0) d += 2 * Math.PI; }
    const steps = Math.max(4, Math.ceil(Math.abs(d) / (Math.PI / 24)));
    const pts = [];
    for (let i = 0; i <= steps; i++) { const a = a0 + d * i / steps; pts.push(fromXY(c, rM * Math.cos(a), rM * Math.sin(a))); }
    return pts;
  }
  // Cap OpenAir (degrés, 0 = nord, horaire) -> angle trigonométrique
  const brgToAng = (b) => (90 - b) * Math.PI / 180;

  function supKeys(s) {
    const out = [];
    for (const m of String(s).matchAll(/SUP\s*AIP(?:\s*AIRAC)?\s*(\d{1,3})\s*\/\s*(\d{2,4})/gi)) {
      const k = `${String(+m[1]).padStart(3, "0")}/${m[2].slice(-2)}`;
      if (!out.includes(k)) out.push(k);
    }
    return out;
  }
  // Numéros de NOTAM : complets (« LFFA-R3114/26 ») ou courts (« NOTAM R3114/26 »).
  // Les NOTAM français du bulletin SOFIA portent le préfixe LFFA : on le rajoute aux numéros courts.
  function notamIds(s) {
    const out = new Set(String(s).match(/\b[A-Z]{4}-[A-Z]\d{4}\/\d{2}\b/g) || []);
    for (const m of String(s).matchAll(/\bNOTAM\s+([A-Z]\d{4}\/\d{2})\b/gi)) out.add("LFFA-" + m[1].toUpperCase());
    return [...out];
  }
  // En-tête de section : « *------------- SUP AIP 250/26 -------------- ». Il rattache toutes les zones qui suivent,
  // jusqu'à la section suivante (convention du fichier de décembre 2026, où le nom AN ne porte pas le numéro).
  const SECTION = /^\*\s*-{3,}\s*(.*?)\s*-{3,}\s*$/;

  function parse(text) {
    const lines = String(text || "").replace(/\r/g, "").split("\n");
    const zones = [];
    const listed = {};           // SUP AIP cités dans l'en-tête du fichier, avec la note de l'expert
    let pendingComments = [], z = null, center = null, dir = "+", seenFirst = false, section = "";
    let updated = "";            // « * Mise à jour : 05/12/2026 », si le fichier l'indique

    const close = () => {
      if (!z) return;
      if (z.poly.length > 2) {
        const tag = [z.name, z.section, ...z.comments].join(" ");
        z.sups = supKeys(tag);
        z.notams = notamIds(tag);
        zones.push(z);
      }
      z = null; center = null; dir = "+";
    };

    for (const raw of lines) {
      const l = raw.trim();
      // Une ligne vide sépare : les commentaires d'avant ne décrivent pas la zone suivante
      if (!l) { pendingComments = []; continue; }
      if (l.startsWith("*")) {
        const sec = l.match(SECTION);
        if (sec && sec[1]) { section = sec[1]; continue; }   // un trait seul ne change pas de section
        if (!updated) { const u = l.match(/Mise\s+[àa]\s+jour\s*:\s*(\d{2}\/\d{2}\/\d{4})/i); if (u) updated = u[1]; }
        if (!seenFirst) {
          const m = l.match(/^\*\s*SUP\s*AIP\s*(\d{1,3})\s*\/\s*(\d{2,4})\s*(.*)$/i);
          if (m) listed[`${String(+m[1]).padStart(3, "0")}/${m[2].slice(-2)}`] = m[3].trim();
        }
        pendingComments.push(l.slice(1).trim());
        continue;
      }
      const [cmd] = l.split(/\s+/);
      const rest = l.slice(cmd.length).trim();
      // Une ligne de géométrie : les commentaires lus juste avant appartiennent à la zone en cours
      if (cmd.toUpperCase() !== "AC") pendingComments = [];
      switch (cmd.toUpperCase()) {
        case "AC":
          close(); seenFirst = true;
          z = { cls: rest, name: "", ay: "", ah: "", al: "", poly: [], comments: pendingComments, section };
          pendingComments = [];
          break;
        case "AN": if (z) z.name = rest; break;
        case "AY": if (z) z.ay = rest; break;
        case "AH": if (z) z.ah = rest; break;
        case "AL": if (z) z.al = rest; break;
        case "V": {
          const mX = rest.match(/^X\s*=\s*(.+)$/i), mD = rest.match(/^D\s*=\s*([+-])/i);
          if (mX) center = coord(mX[1]);
          if (mD) dir = mD[1];
          break;
        }
        case "DP": { const p = coord(rest); if (z && p) z.poly.push(p); break; }
        case "DC": {
          const r = parseFloat(rest.replace(",", "."));
          if (z && center && r > 0) z.poly.push(...circle(center, r * NM_M));
          break;
        }
        case "DB": {
          const [p0, p1] = coords(rest);
          if (z && center && p0 && p1) {
            const a = toXY(center, p0), b = toXY(center, p1);
            z.poly.push(...arc(center, Math.hypot(a[0], a[1]), Math.atan2(a[1], a[0]), Math.atan2(b[1], b[0]), dir));
          }
          break;
        }
        case "DA": {
          const [r, b0, b1] = rest.split(",").map((s) => parseFloat(s));
          if (z && center && r > 0) z.poly.push(...arc(center, r * NM_M, brgToAng(b0), brgToAng(b1), dir));
          break;
        }
      }
    }
    close();
    return { zones, listed, updated };
  }

  return { parse, supKeys };
})();
