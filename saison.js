/* Police Management — décor de saison en arrière-plan (17 novembre 2026)
   Temps des Fêtes (15 novembre au 6 janvier) : beaucoup de flocons · Hiver : flocons · Printemps : pétales
   Été : lucioles · Automne : feuilles d'érable.
   Derrière tout le contenu, jamais cliquable. Désactivé en mode nuit rouge, si l'appareil demande moins
   d'animations ou quand l'onglet est caché. Aucun réglage pour les membres : seul DECOR_ACTIF ci-dessous le retire. */
(() => {
  "use strict";
  const lire = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  function saisonDu(d) {
    const force = lire("pm-saison-force"); // essais seulement : hiver, noel, printemps, ete, automne
    if (force) return force;
    const m = d.getMonth() + 1, j = d.getDate(), v = m * 100 + j;
    if (v >= 1115 || v <= 106) return "noel";
    if (v <= 319) return "hiver";
    if (v <= 620) return "printemps";
    if (v <= 921) return "ete";
    return "automne";
  }

  const toile = document.createElement("canvas");
  toile.id = "decor-saison";
  toile.setAttribute("aria-hidden", "true");
  const ctx = toile.getContext("2d");
  let L = 0, H = 0, dpr = 1, parts = [], saison = "", clair = false, anim = 0, dernier = 0, actif = false;

  const moinsMouvement = matchMedia("(prefers-reduced-motion: reduce)");
  // Décidé dans le code seulement (aucun réglage pour les membres). Mettre false pour retirer le décor pour tout le monde.
  const DECOR_ACTIF = true;
  const voulu = () => DECOR_ACTIF && !moinsMouvement.matches && document.documentElement.dataset.style !== "nuit";

  function fondClair() {
    const c = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
    if (!c) return false;
    const [r, g, b] = c.map(Number);
    return 0.299 * r + 0.587 * g + 0.114 * b > 150;
  }

  const hasard = (a, b) => a + Math.random() * (b - a);
  function nouvelle(depart) {
    const p = { x: hasard(0, L), y: depart ? hasard(-H, 0) : hasard(0, H), t: hasard(0, Math.PI * 2) };
    if (saison === "noel" || saison === "hiver") {
      p.r = hasard(1.5, 4.2); p.vy = hasard(18, 45) * (p.r / 3); p.vx = hasard(-8, 8); p.a = hasard(.35, .85); p.cristal = p.r > 3.3;
    } else if (saison === "automne") {
      p.r = hasard(8, 14); p.vy = hasard(22, 40); p.vx = hasard(-10, 10); p.rot = hasard(0, 6.3); p.vr = hasard(-1.2, 1.2);
      p.c = ["#D9481C", "#E8792A", "#C0392B", "#F2A33A", "#A93A1F"][Math.floor(Math.random() * 5)]; p.a = hasard(.45, .75);
    } else if (saison === "printemps") {
      p.r = hasard(3, 6); p.vy = hasard(14, 28); p.vx = hasard(4, 14); p.rot = hasard(0, 6.3); p.vr = hasard(-1, 1);
      p.c = ["#F7B7C8", "#FBD3DE", "#F49AB3", "#FFFFFF"][Math.floor(Math.random() * 4)]; p.a = hasard(.45, .8);
    } else { // été : lucioles qui flottent et clignotent
      p.y = hasard(H * .25, H); p.r = hasard(1.5, 2.8); p.vx = hasard(-8, 8); p.vy = hasard(-6, 6); p.f = hasard(.6, 1.6); p.a = 0;
    }
    return p;
  }
  function nombre() {
    const base = Math.min(1, (L * H) / (1280 * 800));
    const n = { noel: 110, hiver: 70, automne: 22, printemps: 26, ete: 28 }[saison] || 0;
    return Math.max(8, Math.round(n * (0.45 + 0.55 * base)));
  }
  function dimensionner() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    L = innerWidth; H = innerHeight;
    toile.width = Math.round(L * dpr); toile.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function peupler() { parts = Array.from({ length: nombre() }, () => nouvelle(false)); }

  function flocon(p, coul) {
    ctx.globalAlpha = p.a;
    if (!p.cristal) { ctx.fillStyle = coul; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.2832); ctx.fill(); return; }
    ctx.strokeStyle = coul; ctx.lineWidth = 1; ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const an = p.t + i * Math.PI / 3, dx = Math.cos(an), dy = Math.sin(an), R = p.r * 1.9;
      ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + dx * R, p.y + dy * R);
      const bx = p.x + dx * R * .55, by = p.y + dy * R * .55;
      ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(an + .7) * R * .35, by + Math.sin(an + .7) * R * .35);
      ctx.moveTo(bx, by); ctx.lineTo(bx + Math.cos(an - .7) * R * .35, by + Math.sin(an - .7) * R * .35);
    }
    ctx.stroke();
  }
  function feuille(p) {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, .55 + .45 * Math.abs(Math.cos(p.t * 1.3)));
    ctx.globalAlpha = p.a; ctx.fillStyle = p.c; ctx.beginPath();
    const r = p.r; // feuille d'érable simplifiée : 5 lobes
    for (let i = 0; i < 10; i++) { const an = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * .45 : r; ctx.lineTo(Math.cos(an) * rr, Math.sin(an) * rr); }
    ctx.closePath(); ctx.fill();
    ctx.globalAlpha = p.a * .8; ctx.strokeStyle = p.c; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(0, r * .3); ctx.lineTo(0, r * 1.15); ctx.stroke();
    ctx.restore();
  }
  function petale(p) {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, .5 + .5 * Math.abs(Math.sin(p.t)));
    ctx.globalAlpha = p.a; ctx.fillStyle = p.c; ctx.beginPath(); ctx.ellipse(0, 0, p.r, p.r * .6, 0, 0, 6.2832); ctx.fill(); ctx.restore();
  }
  function luciole(p) {
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
    g.addColorStop(0, clair ? "rgba(214,160,20,1)" : "rgba(255,236,140,1)"); g.addColorStop(1, "rgba(255,220,90,0)");
    ctx.globalAlpha = p.a; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 4, 0, 6.2832); ctx.fill();
  }

  function image(ms) {
    anim = requestAnimationFrame(image);
    if (ms - dernier < 33) return; // environ 30 images/s : léger pour la pile
    const dt = Math.min(.1, (ms - (dernier || ms)) / 1000); dernier = ms;
    ctx.clearRect(0, 0, L, H);
    const coulNeige = clair ? "rgba(120,150,190,1)" : "rgba(255,255,255,1)";
    for (const p of parts) {
      p.t += dt;
      if (saison === "ete") {
        p.vx += hasard(-12, 12) * dt; p.vy += hasard(-12, 12) * dt; p.vx = Math.max(-14, Math.min(14, p.vx)); p.vy = Math.max(-10, Math.min(10, p.vy));
        p.x += p.vx * dt; p.y += p.vy * dt; p.a = Math.max(0, Math.sin(p.t * p.f)) * .8;
        if (p.x < -20) p.x = L + 20; if (p.x > L + 20) p.x = -20; if (p.y < H * .15) p.vy = Math.abs(p.vy); if (p.y > H + 10) p.y = H * .3;
        luciole(p); continue;
      }
      p.x += (p.vx + Math.sin(p.t * .9) * 12) * dt; p.y += p.vy * dt;
      if (p.rot !== undefined) p.rot += p.vr * dt;
      if (p.y > H + 20 || p.x < -30 || p.x > L + 30) Object.assign(p, nouvelle(true), { y: -15 });
      if (saison === "automne") feuille(p); else if (saison === "printemps") petale(p); else flocon(p, coulNeige);
    }
    ctx.globalAlpha = 1;
  }

  function demarrer() {
    if (anim) return;
    dernier = 0; anim = requestAnimationFrame(image);
  }
  function arreter() { if (anim) cancelAnimationFrame(anim); anim = 0; }

  function maj() {
    const doit = voulu();
    if (!doit) { arreter(); toile.remove(); actif = false; return; }
    if (!toile.isConnected) document.body.prepend(toile);
    const s = saisonDu(new Date());
    clair = fondClair();
    if (!actif || s !== saison) { saison = s; dimensionner(); peupler(); }
    actif = true;
    if (document.hidden) arreter(); else demarrer();
  }

  function init() {
    maj();
    planifierTraineau(true);
    let minut;
    addEventListener("resize", () => { clearTimeout(minut); minut = setTimeout(() => { if (actif) { dimensionner(); peupler(); } }, 200); });
    document.addEventListener("visibilitychange", maj);
    moinsMouvement.addEventListener && moinsMouvement.addEventListener("change", maj);
    // Changement de style ou de thème (mode nuit rouge, clair/sombre)
    new MutationObserver(() => setTimeout(maj, 50)).observe(document.documentElement, { attributes: true, attributeFilter: ["data-style", "data-theme"] });
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => setTimeout(maj, 50));
  }
  /* Père Noël en traîneau : passe de temps en temps, au hasard, derrière le contenu (Temps des Fêtes seulement) */
  const TRAINEAU = `<svg viewBox="0 0 320 90" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <g class="tr-scintille" fill="#FFE7A0">${Array.from({ length: 14 }, (_, i) => `<circle cx="${300 - i * 9 + (i % 2) * 3}" cy="${58 + Math.sin(i) * 6}" r="${(1.8 - i * 0.1).toFixed(2)}" opacity="${(0.9 - i * 0.06).toFixed(2)}"/>`).join("")}</g>
    <g class="tr-rennes" fill="#7A4A2B" stroke="#7A4A2B" stroke-width="2.2" stroke-linecap="round">
      ${[0, 38, 76].map((x) => `<g transform="translate(${x + 52} ${x === 38 ? -3 : 0}) scale(-1 1)"><ellipse cx="22" cy="40" rx="15" ry="6.5"/><path d="M33 36 L41 27" fill="none"/><ellipse cx="43" cy="25" rx="5" ry="3.6"/><path d="M42 22 L40 13 M40 17 L35 14 M44 22 L47 13 M46 17 L51 15" fill="none" stroke-width="1.6"/><path d="M12 45 L6 54 M18 46 L16 56 M28 46 L32 55 M33 44 L40 52" fill="none" stroke-width="2"/><path d="M8 38 L3 36" fill="none" stroke-width="2"/>${x === 0 ? '<circle cx="47.5" cy="25.5" r="2.2" fill="#E23B3B" stroke="none"/>' : ""}</g>`).join("")}
    </g>
    <path d="M60 38 C 110 44, 150 46, 182 50" fill="none" stroke="#C8A35A" stroke-width="1.4"/>
    <g class="tr-traineau">
      <path d="M 254 66 Q 260 66 260 60 L 192 60 Q 180 60 176 50 L 170 50 Q 174 70 196 70 L 250 70 Q 256 70 254 66 Z" fill="#C9A227"/>
      <path d="M186 60 L 186 44 Q 186 38 194 38 L 232 38 Q 246 38 246 50 L 246 60 Z" fill="#C8102E"/>
      <path d="M186 46 L 246 46" stroke="#F3D36B" stroke-width="2"/>
      <rect x="224" y="24" width="18" height="16" rx="3" fill="#2E7D4F"/><rect x="231" y="24" width="4" height="16" fill="#F3D36B"/>
      <circle cx="204" cy="26" r="9" fill="#C8102E"/>
      <circle cx="204" cy="17" r="6" fill="#F5D0B5"/>
      <path d="M197 15 Q 204 2 214 8 L 210 14 Z" fill="#C8102E"/><circle cx="214" cy="8" r="2.4" fill="#fff"/>
      <path d="M198 14 L 210 14" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
      <path d="M199 20 Q 204 30 209 20 Z" fill="#fff"/>
      <path d="M196 30 L 184 34" stroke="#C8102E" stroke-width="4" stroke-linecap="round"/>
    </g>
  </svg>`;
  let minuteurTraineau = 0;
  function passerTraineau() {
    if (!actif || saison !== "noel" || document.hidden || !voulu()) return;
    const el = document.createElement("div");
    el.className = "pere-noel"; el.setAttribute("aria-hidden", "true");
    el.innerHTML = TRAINEAU;
    const versDroite = Math.random() < 0.5, haut = 8 + Math.random() * 38, duree = 11000 + Math.random() * 5000, largeur = Math.min(320, innerWidth * 0.6);
    el.style.top = haut + "vh"; el.style.width = largeur + "px";
    // le dessin avance vers la gauche (rennes devant) : on le retourne quand il va vers la droite
    document.body.prepend(el);
    const depart = versDroite ? -largeur - 20 : innerWidth + 20, arrivee = versDroite ? innerWidth + 20 : -largeur - 20, montee = -(20 + Math.random() * 60);
    const a = el.animate([
      { transform: `translate(${depart}px, 0) ${versDroite ? "scaleX(-1)" : ""}`, opacity: 0 },
      { opacity: clair ? 0.9 : 1, offset: 0.08 },
      { transform: `translate(${(depart + arrivee) / 2}px, ${montee / 2}px) ${versDroite ? "scaleX(-1)" : ""}`, offset: 0.5 },
      { opacity: clair ? 0.9 : 1, offset: 0.92 },
      { transform: `translate(${arrivee}px, ${montee}px) ${versDroite ? "scaleX(-1)" : ""}`, opacity: 0 },
    ], { duration: duree, easing: "linear" });
    a.onfinish = a.oncancel = () => el.remove();
  }
  function planifierTraineau(premier) {
    clearTimeout(minuteurTraineau);
    // première fois entre 30 s et 2 min, ensuite toutes les 3 à 9 minutes environ
    const delai = premier ? 30000 + Math.random() * 90000 : 180000 + Math.random() * 360000;
    minuteurTraineau = setTimeout(() => { passerTraineau(); planifierTraineau(false); }, delai);
  }
  window.pmSaison = {
    traineau: () => { const v = actif; actif = true; const s0 = saison; saison = "noel"; passerTraineau(); saison = s0; actif = v; }, // essai

    nom: () => saisonDu(new Date()),
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
