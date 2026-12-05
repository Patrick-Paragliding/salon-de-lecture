/* CLAUDE-BRIEFING — lecture d'un PDF SOFIA-Briefing (PIB trajet) et découpage en NOTAM.
   Aucune donnée n'est envoyée : tout se passe dans le navigateur.
   Dépend de pdf.js (window.pdfjsLib) et de data/aerodromes.js (window.AERODROMES). */
window.SOFIA = (() => {
  "use strict";

  const SIA_SUP_LIST = "https://www.sia.aviation-civile.gouv.fr/documents/supaip/aip/id/6";
  const AZBA_URL = "https://www.sia.aviation-civile.gouv.fr/schedules";
  const NM = 1.852;
  const FT = 0.3048;

  // ---------- Outils ----------
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[‘’]/g, "'").toUpperCase().replace(/\s+/g, " ").trim();

  // Vérifié le 28/11/2026 : lf_sup_2026_076_fr.pdf (SUP AIP) et lf_sup_a_2025_207_fr.pdf (SUP AIP AIRAC)
  function supUrl(num, yr, airac) {
    const y = yr.length === 2 ? "20" + yr : yr;
    return `https://www.sia.aviation-civile.gouv.fr/media/store/documents/file/l/f/lf_sup_${airac ? "a_" : ""}${y}_${String(+num).padStart(3, "0")}_fr.pdf`;
  }

  // "28-11-2026 10:14" ou "28 11 2026 10:14" -> Date UTC
  function parseUtc(s) {
    const m = String(s || "").match(/(\d{2})[-\/ ](\d{2})[-\/ ](\d{4})\s+(\d{2}):?(\d{2})/);
    return m ? new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5])) : null;
  }

  // Limite verticale -> { ft, label, ref }
  function parseAlt(raw) {
    const s = norm(raw);
    if (!s) return null;
    if (/^(SFC|GND)/.test(s)) return { ft: 0, ref: "SFC", label: "SFC" };
    if (/^UNL/.test(s)) return { ft: Infinity, ref: "UNL", label: "illimité" };
    let m = s.match(/^FL\s*(\d{2,3})/);
    if (m) {
      const ft = +m[1] * 100;
      return { ft, ref: "FL", label: `FL${m[1].padStart(3, "0")} (≈${Math.round(ft * FT / 10) * 10} m)` };
    }
    m = s.match(/^(\d+)\s*(FT|M)\b\s*(AMSL|AGL|ASFC|SOL)?/);
    if (m) {
      const isM = m[2] === "M";
      const ft = isM ? +m[1] / FT : +m[1];
      const agl = /AGL|ASFC|SOL/.test(m[3] || "");
      const metres = isM ? +m[1] : Math.round(+m[1] * FT / 10) * 10;
      return { ft, ref: agl ? "AGL" : "AMSL", label: `${isM ? m[1] + " m" : m[1] + " ft"} ${agl ? "sol" : "AMSL"}${isM ? "" : ` (${metres} m)`}` };
    }
    return { ft: NaN, ref: "?", label: raw.trim() };
  }

  // Q) LFFF / QRTTT / IV / BO / W / 000/065 / 4803N00119E021
  function parseQ(q) {
    const m = String(q || "").replace(/\s+/g, " ").match(
      /([A-Z]{4})\s*\/\s*(Q[A-Z]{4})\s*\/[^\/]*\/[^\/]*\/[^\/]*\/\s*(\d{3})\s*\/\s*(\d{3})\s*\/\s*(\d{2})(\d{2})([NS])\s*(\d{3})(\d{2})([EW])\s*(\d{3})/
    );
    if (!m) return null;
    let lat = +m[5] + +m[6] / 60; if (m[7] === "S") lat = -lat;
    let lon = +m[8] + +m[9] / 60; if (m[10] === "W") lon = -lon;
    return { fir: m[1], code: m[2], lowerFl: +m[3], upperFl: +m[4], lat, lon, radiusNm: +m[11] };
  }

  // ---------- Texte lisible (fini les majuscules) ----------
  const KEEP = new Set(("ZRT ZDT ZIT ZP CTR TMA CTA RMZ TMZ SIV AFIS ATS ATC LTA SUP AIP AIRAC NOTAM FL FT AMSL AGL ASFC SFC UNL " +
    "ARP RDL PSN UTC VFR IFR ULM VHF UHF FIR UIR DREAL FFVL RFFS DGA FBZ AZBA RTBA ZSM PJE AD HEL HLP FATO TLOF MHZ KHZ NM KM " +
    "SIA CDC OACI GPS GNSS RNAV DME VOR NDB ILS PAPI SSR APP TWR CSCAM BIV MC TPO OMC FA OPS POC NR U/S H24 HJ HN SR SS " +
    "MON TUE WED THU FRI SAT SUN PSN TEMPO ENR CNL TRA TSA CBA AWY").split(" "));

  function lisible(text) {
    return String(text || "").split("\n").map((line) => {
      let out = line.replace(/[A-ZÀ-ÖØ-Ý0-9][A-ZÀ-ÖØ-Ý0-9\/\.\-]*/g, (w) => {
        const bare = w.replace(/[\.\-]+$/, "");
        if (/\d/.test(w) || KEEP.has(bare) || /^LF[A-Z]{2}$/.test(bare) || /^[A-Z]{4}-[A-Z]\d{4}/.test(w)) return w;
        return w.toLowerCase();
      });
      return out.replace(/(^\s*|[.!?]\s+|^\s*-\s*)([a-zà-ÿ])/g, (m0, p, c) => p + c.toUpperCase());
    }).join("\n");
  }

  // ---------- Rubriques ----------
  const RUBRIQUES = [
    { key: "restr", label: "Restrictions", rx: /^RESTRICTIONS DE L'ESPACE AERIEN$/ },
    { key: "warn", label: "Avertissements", rx: /^AVERTISSEMENTS?$/ },
    { key: "orga", label: "Organisation de l'espace et ATS", rx: /^(ORGANISATION DE L'ESPACE AERIEN.*|SERVICES DE LA CIRCULATION AERIENNE.*)$/ },
    { key: "ad", label: "Aérodromes et installations", rx: /^(INSTALLATIONS ET SERVICES|NAVIGATION AERIENNE.*|AIDES? A LA NAVIGATION.*|PISTES?.*|PROCEDURES.*|AERODROMES?)$/ },
    { key: "obst", label: "Obstacles", rx: /^OBSTACLES?$/ },
    { key: "autre", label: "Autres informations", rx: /^AUTRES INFORMATIONS$/ }
  ];
  const SECTIONS = [
    { key: "dep", label: "Aérodrome de départ", rx: /^AERODROME DE DEPART$/ },
    { key: "dest", label: "Aérodrome de destination", rx: /^AERODROME DE DESTINATION$/ },
    { key: "alt", label: "Aérodrome de dégagement", rx: /^AERODROMES? DE DEGAGEMENT$/ },
    { key: "enr", label: "En-route", rx: /^EN-ROUTE$/ }
  ];
  function rubriqueFromQ(code) {
    const c = (code || "").charAt(1);
    return { R: "restr", W: "warn", O: "obst", A: "orga", S: "orga", F: "ad", M: "ad", L: "ad", I: "ad", N: "ad", P: "orga" }[c] || "autre";
  }

  // ---------- Extraction PDF ----------
  async function pdfToPages(arrayBuffer) {
    const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const tc = await (await pdf.getPage(p)).getTextContent();
      const items = tc.items.filter((it) => it.str && it.str.trim())
        .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0 }));
      // Regroupe par ligne (même y à 2,5 pt près), puis par x
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        let line = lines.find((l) => Math.abs(l.y - it.y) < 2.5);
        if (!line) { line = { y: it.y, items: [] }; lines.push(line); }
        line.items.push(it);
      }
      lines.sort((a, b) => b.y - a.y);
      pages.push({
        items,
        lines: lines.map((l) => {
          l.items.sort((a, b) => a.x - b.x);
          let text = "", prevEnd = null;
          for (const it of l.items) {
            if (prevEnd !== null && it.x - prevEnd > 1) text += " ";
            text += it.str;
            prevEnd = it.x + it.w;
          }
          return { text: text.replace(/\s+/g, " ").trim(), x: l.items[0].x, y: l.y };
        }).filter((l) => l.text)
      });
    }
    return pages;
  }

  // Bandeau du PIB : une étiquette, sa valeur juste en dessous
  function parseParams(page1) {
    const items = page1.items;
    const defs = {
      generatedAt: /^Date\s+et\s+Heure\s+de\s+production/i,
      departureTime: /^Date\s+et\s+heure\s+de\s+d[ée]part/i,
      duration: /^Dur[ée]e/i,
      rules: /^R[èe]gle\s+de\s+vol/i,
      departure: /^D[ée]part$/i,
      destination: /^Destination/i,
      floorFl: /^Plancher/i,
      ceilingFl: /^Plafond/i,
      radiusNm: /^Rayon/i,
      halfCorridorNm: /^Demi-couloir/i,
      waypoints: /^Points?\s+tournants?/i
    };
    const raw = {};
    for (const [key, rx] of Object.entries(defs)) {
      const lbl = items.find((it) => rx.test(it.str.trim()));
      if (!lbl) continue;
      const below = items.filter((it) => it !== lbl && Math.abs(it.x - lbl.x) < 40 && lbl.y - it.y > 2 && lbl.y - it.y < 30);
      if (!below.length) continue;
      const yTop = Math.max(...below.map((b) => b.y));
      raw[key] = below.filter((b) => yTop - b.y < 4 || key === "waypoints").sort((a, b) => b.y - a.y || a.x - b.x)
        .map((b) => b.str.trim()).join(" ").trim();
    }
    const num = (s, d) => { const m = String(s || "").match(/\d+(?:[.,]\d+)?/); return m ? parseFloat(m[0].replace(",", ".")) : d; };
    const dep = (raw.departure || "").match(/\b[A-Z]{4}\b/)?.[0] || "";
    const dest = (raw.destination || "").match(/\b[A-Z]{4}\b/)?.[0] || "";
    const wps = ((raw.waypoints || "").match(/\b[A-Z]{4}\b/g) || []).filter((c) => c !== dep && c !== dest);
    const dur = String(raw.duration || "").match(/(\d{1,2})h?(\d{2})/);
    const durationMin = dur ? +dur[1] * 60 + +dur[2] : null;
    return {
      raw,
      generatedAt: parseUtc(raw.generatedAt),
      departureTime: parseUtc(raw.departureTime),
      durationMin,
      rules: raw.rules || "",
      departure: dep, destination: dest, waypoints: wps,
      floorFl: num(raw.floorFl, 0),
      ceilingFl: num(raw.ceilingFl, null),
      radiusNm: num(raw.radiusNm, null),
      halfCorridorNm: num(raw.halfCorridorNm, null)
    };
  }

  function isLocationLine(text) {
    const m = text.match(/^([A-Z]{4})\s+([A-Z][A-Z' \-]+)$/);
    if (!m || /^[A-Z]{4}-[A-Z]\d/.test(text)) return false;
    return m[1] === "LFXX" || / FIR\b/.test(text) || !!(window.AERODROMES && window.AERODROMES[m[1]]);
  }

  function parseNotams(pages) {
    const notams = [];
    let section = null, rubrique = null, location = "", cur = null, field = null, started = false;

    const flush = () => {
      if (!cur) return;
      cur.e = cur.e.trim(); cur.d = cur.d.trim();
      notams.push(finish(cur));
      cur = null; field = null;
    };

    for (const page of pages) {
      for (const ln of page.lines) {
        const t = ln.text;
        const n = norm(t);
        if (/^SIA FRANCE - SOFIA-BRIEFING/.test(n)) continue;

        const sec = SECTIONS.find((s) => s.rx.test(n));
        if (sec) { flush(); section = sec.key; rubrique = null; location = ""; started = true; continue; }
        const rub = RUBRIQUES.find((r) => r.rx.test(n));
        // En-route : rubrique puis lieu. Aérodromes : lieu puis rubrique (on garde le lieu).
        if (rub) { flush(); rubrique = rub.key; if (section === "enr" || !section) location = ""; started = true; continue; }
        if (!started) continue;

        const id = t.match(/^([A-Z]{4}-[A-Z]\d{4}\/\d{2})\b/);
        if (id) {
          flush();
          cur = { id: id[1], section, rubrique, location, du: "", au: "", a: "", q: "", d: "", e: "", f: "", g: "" };
          continue;
        }
        // Après G), ou hors NOTAM : ligne de lieu (« LFRK CAEN CARPIQUET », « LFFF FIR PARIS FIR »)
        if ((!cur || field === "g" || field === "e" || field === "d") && isLocationLine(t)) {
          flush(); location = t; continue;
        }
        if (!cur) continue;

        let m;
        if ((m = t.match(/^DU\s*:\s*(.+?)\s+AU\s*:\s*(.+)$/))) { cur.du = m[1]; cur.au = m[2]; field = "du"; continue; }
        if ((m = t.match(/^A\)\s*(.*)$/))) { cur.a = m[1]; field = "a"; continue; }
        if ((m = t.match(/^Q\)\s*(.*)$/))) { cur.q = m[1]; field = "q"; continue; }
        if ((m = t.match(/^D\)\s*(.*)$/))) { cur.d = m[1]; field = "d"; continue; }
        if ((m = t.match(/^E\)\s*(.*)$/))) { cur.e = m[1]; field = "e"; continue; }
        if ((m = t.match(/^F\)\s*(.*?)(?:\s+G\)\s*(.*))?$/))) { cur.f = m[1]; if (m[2]) { cur.g = m[2]; field = "g"; } else field = "f"; continue; }
        if ((m = t.match(/^G\)\s*(.*)$/))) { cur.g = m[1]; field = "g"; continue; }
        if (field === "e") cur.e += "\n" + t;
        else if (field === "d") cur.d += " " + t;
        else if (field === "q") cur.q += " " + t;
      }
    }
    flush();
    return notams;
  }

  const DASHES = /^-{5,}$/;
  function finish(c) {
    const q = parseQ(c.q);
    // Sans F)/G), on se rabat sur la ligne Q (en FL, arrondie) et on le dit
    const lower = parseAlt(c.f) || (q ? { ft: q.lowerFl * 100, ref: "Q", label: q.lowerFl ? `FL${String(q.lowerFl).padStart(3, "0")} (ligne Q)` : "SFC" } : null);
    const upper = parseAlt(c.g) || (q ? { ft: q.upperFl >= 999 ? Infinity : q.upperFl * 100, ref: "Q", label: q.upperFl >= 999 ? "illimité (ligne Q)" : `FL${String(q.upperFl).padStart(3, "0")} (ligne Q)` } : null);
    const type = q ? (q.code[1] === "R" ? "R" : q.code[1] === "W" ? "W" : "X") : (c.id.charAt(5) === "R" ? "R" : c.id.charAt(5) === "W" ? "W" : "X");

    const sups = [];
    for (const m of c.e.matchAll(/SUP\s*AIP(\s*AIRAC)?\s*(\d{1,3})\s*\/\s*(\d{2,4})/gi)) {
      const key = `${String(+m[2]).padStart(3, "0")}/${m[3].slice(-2)}`;
      const label = `SUP AIP ${m[1] ? "AIRAC " : ""}${key}`;
      if (!sups.some((s) => s.label === label)) sups.push({ key, label, url: supUrl(m[2], m[3], !!m[1]) });
    }
    const trigger = /NOTAM\s+TRIGGER/i.test(c.e);

    // Titre : la première phrase utile du texte E
    const bodyLines = c.e.split("\n").map((l) => l.trim()).filter((l) => l && !DASHES.test(l)
      && !/^LES DISPOSITIONS CONTENUES DANS/.test(l) && !/^CE SUP AIP EST DISPONIBLE/.test(l));
    let body = bodyLines.join(" ").replace(/^NOTAM\s+TRIGGER\s*-?\s*SUP\s*AIP(\s*AIRAC)?\s*\d{1,3}\s*\/\s*\d{2,4}(\s+MODIFIE)?\s*[:.]?\s*/i, "");
    let title = body.split(/(?<=[.:])\s/)[0].replace(/[.:]$/, "");
    if (title.length > 120) title = title.slice(0, 117).replace(/\s+\S*$/, "") + "…";

    const du = parseUtc(c.du);
    const perm = /PERM/.test(c.au);
    const au = perm ? null : parseUtc(c.au);
    return {
      id: c.id, section: c.section, rubrique: c.rubrique || rubriqueFromQ(q && q.code), location: c.location,
      type, q, lower, upper, du, au, perm, estimated: /EST/.test(c.au), schedule: c.d,
      a: c.a, eRaw: c.e, eText: lisible(c.e), title: lisible(title || c.e.split("\n")[0]),
      sups, trigger
    };
  }

  // ---------- Géométrie du trajet ----------
  function airport(code) {
    const a = window.AERODROMES && window.AERODROMES[code];
    return a ? { code, name: a[0], lat: a[1], lon: a[2] } : null;
  }

  function locate(route, lat, lon) {
    // Distance le long du trajet (km) et distance au trajet (km), projection plane locale
    let best = null, cum = 0;
    for (let i = 0; i < route.length - 1; i++) {
      const A = route[i], B = route[i + 1];
      const lat0 = (A.lat + B.lat) / 2, kx = 111.32 * Math.cos(lat0 * Math.PI / 180), ky = 110.574;
      const bx = (B.lon - A.lon) * kx, by = (B.lat - A.lat) * ky;
      const px = (lon - A.lon) * kx, py = (lat - A.lat) * ky;
      const len2 = bx * bx + by * by, len = Math.sqrt(len2);
      const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
      const dx = px - t * bx, dy = py - t * by;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (!best || d < best.crossKm) best = { alongKm: cum + t * len, crossKm: d };
      cum += len;
    }
    return best ? { ...best, totalKm: cum } : null;
  }

  // ---------- Base des contours SUP AIP (data/supaip-openair.js) ----------
  let baseCache = null;
  function supBase() {
    if (baseCache) return baseCache;
    const src = window.SUPAIP_OPENAIR;
    if (!src || !window.OPENAIR) return (baseCache = { zones: [], listed: {}, info: null });
    const { zones, listed } = window.OPENAIR.parse(src.text);
    const lr = String(src.lastRead || "").match(/(\d{1,3})\s*\/\s*(\d{2})/);
    baseCache = { zones, listed, info: { importedAt: src.importedAt, updated: src.updated || "", source: src.source || "", lastRead: src.lastRead, lastKey: lr ? { num: +lr[1], yy: +lr[2] } : null, count: zones.length } };
    return baseCache;
  }
  // Où en est la base pour un SUP AIP cité par SOFIA ?
  function supStatus(base, key) {
    if (base.zones.some((z) => z.sups.includes(key))) return { code: "contour", label: "contour connu" };
    if (key in base.listed) return { code: "lu", label: "lu par l'expert, pas dessiné" + (base.listed[key] ? ` (${base.listed[key]})` : "") };
    const [num, yy] = key.split("/").map(Number);
    const lk = base.info && base.info.lastKey;
    if (lk && (yy > lk.yy || (yy === lk.yy && num > lk.num))) return { code: "recent", label: "plus récent que la base" };
    return { code: "absent", label: "absent de la base" };
  }
  function inPoly(lat, lon, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  // Distance (km) et position le long du trajet du point des contours le plus proche du trajet
  function contoursVsRoute(route, zones) {
    let best = null;
    for (const z of zones) for (const [lat, lon] of z.poly) {
      const p = locate(route, lat, lon);
      if (p && (!best || p.crossKm < best.crossKm)) best = p;
    }
    // Le trajet traverse-t-il une zone ? (échantillon tous les ~2 km)
    for (let i = 0; i < route.length - 1 && best && best.crossKm > 0; i++) {
      const A = route[i], B = route[i + 1];
      const steps = Math.max(2, Math.ceil(locate([A, B], B.lat, B.lon).totalKm / 2));
      for (let s = 0; s <= steps; s++) {
        const lat = A.lat + (B.lat - A.lat) * s / steps, lon = A.lon + (B.lon - A.lon) * s / steps;
        if (zones.some((z) => inPoly(lat, lon, z.poly))) { best = { ...locate(route, lat, lon), crossKm: 0 }; break; }
      }
    }
    return best;
  }

  // ---------- Point d'entrée ----------
  async function analyse(arrayBuffer) {
    const pages = await pdfToPages(arrayBuffer);
    if (!pages.length) throw new Error("Le PDF est vide.");
    const params = parseParams(pages[0]);
    const notams = parseNotams(pages);
    if (!/PIB/.test(pages[0].lines.map((l) => l.text).join(" ")) && !notams.length) {
      throw new Error("Ce PDF ne ressemble pas à un dossier SOFIA-Briefing (PIB trajet).");
    }

    const codes = [params.departure, ...params.waypoints, params.destination].filter(Boolean);
    const route = codes.map((c) => airport(c) || { code: c, missing: true });
    const known = route.filter((p) => !p.missing);
    const start = params.departureTime;
    const end = start && params.durationMin != null ? new Date(start.getTime() + params.durationMin * 60000) : null;
    const ceilingFt = params.ceilingFl != null ? params.ceilingFl * 100 : null;
    const corridorKm = Math.max(params.halfCorridorNm || 0, params.radiusNm || 0) * NM;

    const base = supBase();
    for (const n of notams) {
      n.aboveCeiling = !!(ceilingFt != null && n.lower && isFinite(n.lower.ft) && n.lower.ft > ceilingFt);
      n.outOfWindow = !!(start && end && ((n.du && n.du >= end) || (n.au && n.au <= start)));
      n.wholeFir = !!(n.q && n.q.radiusNm >= 999);
      // Contours précis : zones de la base rattachées à un SUP AIP cité ou au numéro du NOTAM
      const keys = n.sups.map((s) => s.key);
      n.contours = base.zones.filter((z) => z.sups.some((k) => keys.includes(k)) || z.notams.includes(n.id));
      n.sups.forEach((s) => s.status = supStatus(base, s.key));
      // Cercle Q très large (> 50 NM) sans contour connu : la ligne Q ne dit pas où sont les zones
      n.wide = !!(n.q && !n.wholeFir && n.q.radiusNm > 50 && !n.contours.length);
      // RÈGLE : la géométrie ne retire jamais un NOTAM cité par SOFIA. Elle sert seulement au tri (km)
      // et à un commentaire. C'est au pilote de juger, pas à un recalcul de l'outil.
      n.geoNote = "";
      if (n.contours.length && known.length >= 2) {
        n.pos = contoursVsRoute(known, n.contours);
        if (n.pos) {
          const km = Math.round(n.pos.crossKm);
          n.geoNote = n.pos.crossKm === 0 ? "Contour précis : ton trajet traverse la zone."
            : `Contour précis : la zone la plus proche est à ${km} km du trajet` +
              (n.pos.crossKm > corridorKm ? ", hors de ton couloir. SOFIA la cite d'après son cercle : à toi de juger." : ".");
        }
      } else {
        n.pos = n.q && known.length >= 2 ? locate(known, n.q.lat, n.q.lon) : null;
        if (n.pos && !n.wholeFir && n.pos.crossKm - n.q.radiusNm * NM > corridorKm) {
          n.geoNote = `Centre du cercle Q à ${Math.round(n.pos.crossKm)} km du trajet.`;
        }
      }
      n.alongKm = n.pos ? n.pos.alongKm : null;
      const rw = n.type === "R" || n.type === "W";
      n.concernsFlight = rw && !n.aboveCeiling && !n.outOfWindow && !n.wide && !n.wholeFir;
      // Toute la FIR (rayon 999) : avis généraux (souvent hors France), on les écarte en grisé
      n.toRead = rw && !n.aboveCeiling && !n.outOfWindow && n.wide;
    }
    notams.sort((a, b) => (a.alongKm ?? 1e9) - (b.alongKm ?? 1e9));

    // HYPOTHÈSE À VÉRIFIER AVEC LES EXPERTS (28/11/2026) : SUP AIP activé par NOTAM.
    // - Un NOTAM « TRIGGER » annonce un SUP AIP. S'il existe dans le briefing un autre NOTAM qui cite le même SUP AIP
    //   (NOTAM d'activation), c'est ce NOTAM qu'on montre ; le trigger passe dessous, replié (jamais supprimé).
    // - Si le texte du SUP AIP dit que les zones sont activables par NOTAM et qu'aucun NOTAM d'activation n'est trouvé,
    //   on l'écrit : « pas de NOTAM d'activation trouvé ». L'outil n'en déduit rien sur l'activité de la zone.
    const ACTIVABLE = /ACTIV[A-Z]*\b[^.]{0,60}?\bNOTAM\b/i;
    for (const t of notams.filter((n) => n.trigger && n.sups.length)) {
      t.activableByNotam = ACTIVABLE.test(t.eRaw.replace(/NOTAM\s+TRIGGER/gi, ""));
      const keys = t.sups.map((s) => s.key);
      const acts = notams.filter((n) => n !== t && !n.trigger && n.sups.some((s) => keys.includes(s.key)));
      if (acts.length) {
        t.groupedUnder = acts.map((a) => a.id);
        acts.forEach((a) => (a.triggers = a.triggers || []).push(t));
      } else if (t.activableByNotam) {
        t.noActivation = true;
      }
    }

    const cited = {};
    notams.forEach((n) => n.sups.forEach((s) => { cited[s.key] = s.status; }));
    return { params, route, start, end, ceilingFt, notams, supBase: base.info, supCited: cited, totalKm: known.length >= 2 ? locate(known, known[0].lat, known[0].lon).totalKm : null };
  }

  return { analyse, lisible, parseAlt, parseQ, RUBRIQUES, SIA_SUP_LIST, AZBA_URL, NM, FT };
})();
