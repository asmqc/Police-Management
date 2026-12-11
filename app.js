/* Police Management — application principale */
(() => {
  "use strict";

  const C = window.PE_CONFIG;
  // Feuille de poste retirée pour le moment (17 novembre 2026). Mettre true pour la remettre : rien n'a été effacé.
  const FEUILLE_OFFERTE = false;
  // Ouvert dans l'app iPhone/iPad (WKWebView) : l'app ajoute « PoliceManagementApp » à l'identifiant du navigateur
  const estAppIOS = /PoliceManagementApp/.test(navigator.userAgent);
  // Effet de verre allégé sur les appareils modestes (flou moins coûteux)
  try { if ((navigator.deviceMemory && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4 && !/iPhone|iPad|Mac/.test(navigator.userAgent))) document.documentElement.classList.add("verre-leger"); } catch { /* facultatif */ }
  // App iOS « glass » : les barres (haut et onglets) sont natives, le site cache les siennes
  const pontNatif = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.pm;
  if (pontNatif) document.documentElement.classList.add("app-natif");
  // App ajoutée à l'écran d'accueil de l'iPhone : iOS donne au site une hauteur trop courte (il manque la hauteur de la barre d'état),
  // ce qui laissait une bande vide sous les onglets. On prend la hauteur réelle de l'écran pour que l'app aille jusqu'en bas.
  if (navigator.standalone && /iPhone|iPod/.test(navigator.userAgent)) {
    document.documentElement.classList.add("ios-pwa");
    const majHauteurEcran = () => {
      const paysage = matchMedia("(orientation: landscape)").matches;
      const h = paysage ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
      document.documentElement.style.setProperty("--app-h", Math.max(h, window.innerHeight) + "px");
    };
    majHauteurEcran();
    addEventListener("resize", majHauteurEcran);
    addEventListener("orientationchange", () => setTimeout(majHauteurEcran, 350));
  }
  if (estAppIOS) document.documentElement.classList.add("app-ios");
  // App iPhone récente : la carte prend tout l'écran (pas de barre native du haut sur l'onglet Carte)
  if (pontNatif && /PMCartePleine\//.test(navigator.userAgent)) document.documentElement.classList.add("natif-carte-pleine");
  // Lien « point partagé » : #carte@46.81234,-71.21234
  { const m = (location.hash || "").match(/^#carte@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/); if (m) { try { sessionStorage.setItem("pm-point", JSON.stringify([+m[1], +m[2]])); } catch { /* facultatif */ } } }
  const pointPartageEnAttente = () => { try { return JSON.parse(sessionStorage.getItem("pm-point") || "null"); } catch { return null; } };
  const sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[’'`\-–—]/g, " ").replace(/\s+/g, " ").trim();
  const LEGIS = "https://www.legisquebec.gouv.qc.ca/fr/document/lc/C-24.2";
  // Statistiques anonymes : une section compte au plus une fois par jour et par appareil (aucun identifiant envoyé)
  function compterSection(section) {
    try {
      if (!etat.profil || etat.profil.statut !== "approuve" || !sb) return;
      const jour = new Date().toISOString().slice(0, 10), cle = "pm-compte-" + jour;
      const vus = JSON.parse(localStorage.getItem(cle) || "[]");
      if (vus.includes(section)) return;
      vus.push(section); localStorage.setItem(cle, JSON.stringify(vus));
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith("pm-compte-") && k !== cle) localStorage.removeItem(k); }
      sb.rpc("compter_section", { p_section: section }).then(() => {}, () => {});
    } catch { /* facultatif */ }
  }
  /* Bibliothèque de carte : Apple Plans (MapKit JS) quand le jeton est offert, sinon Leaflet avec OpenStreetMap.
     Chargée à la première ouverture de la carte, ou en arrière-plan quand l'app est au repos (membre connecté). */
  let promesseCarte = null;
  const ajouterScript = (src, attrs = {}) => new Promise((ok, echec) => {
    const sc = document.createElement("script");
    sc.src = src; sc.async = true;
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined) sc[k] = v;
    if (/apple-mapkit\.com\/mk\/6\//.test(src)) { sc.setAttribute("data-callback", "__pmMapKitPret"); sc.setAttribute("data-libraries", "map,annotations,overlays"); }
    sc.onload = () => ok(); sc.onerror = () => echec(new Error(src));
    document.head.appendChild(sc);
  });
  function chargerLeafletSeul() {
    if (window.L && window.L.map) return Promise.resolve();
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "assets/lib/leaflet/leaflet.css";
    document.head.appendChild(css);
    return ajouterScript("assets/lib/leaflet/leaflet.js");
  }
  // Jeton MapKit signé par la fonction jeton-carte (la clé privée reste sur le serveur), valide 30 minutes
  let jetonCarteCache = null;
  async function jetonCarte() {
    if (jetonCarteCache && jetonCarteCache.expire - 120 > Date.now() / 1000) return jetonCarteCache.jeton;
    const { data, error } = await sb.functions.invoke("jeton-carte", { method: "GET" });
    if (error || !data || !data.jeton) throw new Error("jeton");
    jetonCarteCache = data;
    return data.jeton;
  }
  async function chargerCarteApple() {
    if (!etat.session) return false;
    try { if (+localStorage.getItem("pm-carte-apple-ko") > Date.now()) return false; } catch { /* facultatif */ }
    try {
      await jetonCarte();
      await ajouterScript("carte-apple.js?v=" + encodeURIComponent(versionSite()));
      // MapKit JS 6, noyau léger : seules les bibliothèques utilisées sont téléchargées
      const langue = (() => { try { return localStorage.getItem("pm-langue") === "en" ? "en-CA" : "fr-CA"; } catch { return "fr-CA"; } })();
      await Promise.race([
        new Promise((ok, ko) => {
          window.__pmMapKitPret = () => ok();
          ajouterScript("https://cdn.apple-mapkit.com/mk/6/mapkit.core.js", { crossOrigin: "anonymous" }).catch(ko);
        }),
        new Promise((_, ko) => setTimeout(() => ko(new Error("délai")), 15000)),
      ]);
      if (!window.mapkit || !window.PMCarteApple) return false;
      window.mapkit.init({
        authorizationCallback: (fait) => { jetonCarte().then(fait, () => fait("")); },
        language: langue,
      });
      if (typeof window.mapkit.load === "function" && !window.mapkit.Map) await window.mapkit.load(["map", "annotations", "overlays"]);
      // Jeton refusé ou quota atteint : carte de secours pendant 1 h sur cet appareil (le bouton Rafraîchir réessaie tout de suite)
      window.mapkit.addEventListener("error", (e) => {
        console.warn("MapKit", e && e.status);
        try { localStorage.setItem("pm-carte-apple-ko", String(Date.now() + 3600000)); } catch { /* facultatif */ }
        toast("Carte Apple indisponible pour le moment. Rechargez l'app pour utiliser la carte de secours.");
      });
      window.L = window.PMCarteApple.creer(window.mapkit);
      return true;
    } catch (e) {
      console.info("Carte Apple non utilisée :", e.message);
      return false;
    }
  }
  function chargerLeaflet() {
    if (window.L && window.L.map) return Promise.resolve();
    if (promesseCarte) return promesseCarte;
    promesseCarte = (async () => { if (!(await chargerCarteApple())) await chargerLeafletSeul(); })();
    promesseCarte.catch(() => { promesseCarte = null; });
    return promesseCarte;
  }
  setTimeout(() => { const f = () => { if (etat.session) chargerLeaflet().catch(() => {}); }; if (window.requestIdleCallback) requestIdleCallback(f, { timeout: 4000 }); else f(); }, 4000);

  const etat = { session: null, profil: null, vue: "csr", csr: null, corps: [], donnees: {}, carte: null };

  // Thème clair / sombre / automatique, mémorisé sur cet appareil
  function appliquerTheme(t) {
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
    else document.documentElement.removeAttribute("data-theme");
    const sombre = t === "dark" || (t !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", sombre ? "#06070D" : "#E4ECF5");
    try { if (etat.carte && etat.carte.definirTheme) etat.carte.definirTheme(); } catch { /* carte pas encore créée */ }
  }
  // Styles d'interface (repris de l'app iOS)
  const STYLES = [
    { id: "patrouille", nom: "Patrouille", desc: "Bleu nuit, damier, gyrophares", c: ["#08132A", "#E11D2E", "#1D4ED8"] },
    { id: "moderne", nom: "Liquid Glass", desc: "Verre clair ou sombre", c: ["#06070D", "#E0263B", "#2563EB"] },
    { id: "mdt", nom: "Terminal MDT", desc: "Noir, vert, chasse fixe", c: ["#000000", "#33FF66", "#0A140C"] },
    { id: "officiel", nom: "Terminal officiel", desc: "Noir et or", c: ["#0B0B0B", "#D4AF37", "#171512"] },
    { id: "marine", nom: "Marine", desc: "Bleu marine, accents cyan", c: ["#071A33", "#4FC3F7", "#0E2747"] },
    { id: "epure", nom: "Épuré clair", desc: "Sable et blanc", c: ["#3B2F24", "#B07A3C", "#F4EFE6"] },
    { id: "poste", nom: "Poste de police", desc: "Logiciel de poste rétro", c: ["#0A246A", "#3A6EA5", "#ECE9D8"] },
    { id: "nuit", nom: "Nuit rouge", desc: "Auto-patrouille la nuit", c: ["#000000", "#D23A3A", "#140303"] },
  ];
  // Thème unique depuis le 19 novembre 2026 : Liquid Glass clair pour tout le monde.
  // Seul le mode Nuit rouge (vision de nuit en auto-patrouille) reste offert : Réglages ou menu du compte.
  let styleChoisi = "moderne";
  try { if (localStorage.getItem("pm-style") === "nuit") styleChoisi = "nuit"; } catch { /* stockage indisponible */ }
  function appliquerStyle(id) {
    const st = STYLES.find((x) => x.id === id) || STYLES[1];
    if (st.id === "moderne") document.documentElement.removeAttribute("data-style");
    else document.documentElement.setAttribute("data-style", st.id);
    if (st.id !== "moderne") { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", st.c[0]); }
  }
  const themeChoisi = "light";
  appliquerTheme(themeChoisi);
  appliquerStyle(styleChoisi);
  function rendreStyles() {
    const c = document.getElementById("rg-nuit-rouge");
    if (c) c.checked = styleChoisi === "nuit";
  }
  function majChoixTheme() { /* thème unique */ }
  rendreStyles();
  { const c = document.getElementById("rg-nuit-rouge");
    if (c) c.addEventListener("change", () => { if ((styleChoisi === "nuit") !== c.checked) basculerNuitRouge(); }); }

  // Pas de zoom (pincement ou double toucher) ailleurs que sur la carte
  const surCarte = (e) => e.target && e.target.closest && e.target.closest("#carte");
  ["gesturestart", "gesturechange", "gestureend"].forEach((t) => document.addEventListener(t, (e) => { if (!surCarte(e)) e.preventDefault(); }, { passive: false }));
  document.addEventListener("touchmove", (e) => { if (e.touches.length > 1 && !surCarte(e)) e.preventDefault(); }, { passive: false });
  let dernierToucher = 0;
  document.addEventListener("touchend", (e) => {
    const t = Date.now();
    // Les boutons et champs gardent les touchers rapides (ex. changer plusieurs cases d'horaire) : seul le zoom est bloqué
    if (t - dernierToucher < 320 && !surCarte(e) && !(e.target.closest && e.target.closest("button, a, input, textarea, select, label, summary"))) e.preventDefault();
    dernierToucher = t;
  }, { passive: false });
  document.addEventListener("dblclick", (e) => { if (!surCarte(e)) e.preventDefault(); }, { passive: false });

  /* ---------------- Utilitaires d'interface ---------------- */
  let toastMinuteur;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastMinuteur);
    toastMinuteur = setTimeout(() => (t.hidden = true), 3200);
  }
  // Intro : étapes qui défilent, puis fondu dès que le premier écran est prêt (au moins 1,2 s pour être lisible)
  const intro = { debut: performance.now(), i: 0, fini: false };
  const ETAPES_INTRO = ["Connexion sécurisée…", "Vérification de votre compte…", "Chargement de votre horaire…", "Lois et carte à jour…", "Bienvenue"];
  intro.minuteur = setInterval(() => {
    if (intro.i < ETAPES_INTRO.length - 2) intro.i++;
    const e = $("#intro-etape"); if (e) e.textContent = ETAPES_INTRO[intro.i];
    const p = $("#intro-progres"); if (p) p.style.width = Math.round(((intro.i + 1) / ETAPES_INTRO.length) * 100) + "%";
  }, 380);
  function terminerIntro() {
    if (intro.fini) return;
    intro.fini = true;
    const reste = Math.max(0, 1200 - (performance.now() - intro.debut));
    setTimeout(() => {
      clearInterval(intro.minuteur);
      $("#intro-etape").textContent = ETAPES_INTRO[ETAPES_INTRO.length - 1];
      $("#intro-progres").style.width = "100%";
      setTimeout(() => { $("#intro").classList.add("intro-sortie"); setTimeout(() => $("#intro").remove(), 500); }, 220);
    }, reste);
  }
  function montrer(ecran) {
    ["#ecran-chargement", "#ecran-site", "#ecran-auth", "#ecran-attente", "#ecran-mdp-temp", "#ecran-app"].forEach((id) => ($(id).hidden = id !== ecran));
    document.body.classList.toggle("mode-site", ecran === "#ecran-site");
    if (ecran !== "#ecran-chargement") terminerIntro();
    if (ecran !== "#ecran-site" && !document.documentElement.hasAttribute("data-style")) {
      const t = document.documentElement.getAttribute("data-theme");
      const sombre = t === "dark" || (t !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", sombre ? "#06070D" : "#E4ECF5");
    }
  }
  // Site officiel : affiché aux visiteurs non connectés; « Se connecter » et « Demander l'accès » ouvrent l'écran d'authentification
  function montrerAccueilPublic() {
    const h = (location.hash || "").replace("#", "");
    if (etat.forcerAuth) { montrer("#ecran-auth"); return; }
    if (h === "connexion" || h === "demande") { montrer("#ecran-auth"); ongletAuth(h); return; }
    // App installée sur l'écran d'accueil : directement à la connexion
    if (estAppIOS || window.matchMedia("(display-mode: standalone)").matches || navigator.standalone) { montrer("#ecran-auth"); ongletAuth("connexion"); return; }
    montrer("#ecran-site");
    { const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", "#06070D"); }
  }
  function ouvrirAuth(onglet) {
    montrer("#ecran-auth"); ongletAuth(onglet);
    history.replaceState(null, "", "#" + onglet);
    window.scrollTo(0, 0);
    setTimeout(() => (onglet === "connexion" ? $("#cx-courriel") : $("#dm-nom")).focus(), 100);
  }
  document.querySelectorAll("[data-site-auth]").forEach((b) => b.addEventListener("click", () => ouvrirAuth(b.dataset.siteAuth)));
  document.getElementById("auth-retour").addEventListener("click", () => { history.replaceState(null, "", location.pathname); montrer("#ecran-site"); window.scrollTo(0, 0); });
  document.querySelectorAll("[data-site-lien]").forEach((a) => a.addEventListener("click", (e) => {
    const cible = document.querySelector(a.getAttribute("href"));
    if (!cible) return;
    e.preventDefault();
    cible.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  function messageAuth(texte, type = "") {
    const m = $("#auth-message");
    m.textContent = texte;
    m.className = "message " + type;
    m.hidden = !texte;
  }
  function traduireErreur(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (/Invalid login credentials/i.test(m)) return "Courriel ou mot de passe incorrect.";
    if (/banned/i.test(m)) return "Ce compte est bloqué. Communiquez avec l'administrateur.";
    if (/should be different/i.test(m)) return "Le nouveau mot de passe doit être différent de l'ancien.";
    if (/Email not confirmed/i.test(m)) return "Votre courriel n'est pas encore confirmé. Touchez « Recevoir un code de confirmation » ci-dessous, puis entrez le code reçu. L'approbation de l'administrateur confirme aussi votre courriel.";
    if (/Token has expired|otp.*(expired|invalid)|invalid.*(otp|token)/i.test(m)) return "Code invalide ou expiré. Vérifiez les chiffres ou touchez « Renvoyer un code ».";
    if (/security purposes|rate limit/i.test(m)) return "Trop de demandes. Patientez une minute, puis réessayez.";
    if (/already registered|already been registered/i.test(m)) return "Ce courriel a déjà une demande. Utilisez « Connexion » ou « Mot de passe oublié ».";
    if (/Password should be at least/i.test(m)) return "Le mot de passe doit contenir au moins 10 caractères.";
    if (/rate limit|too many/i.test(m)) return "Trop de tentatives. Attendez quelques minutes, puis réessayez.";
    if (/sending .*email|confirmation email|recovery email/i.test(m)) return "Le courriel n'a pas pu être envoyé pour le moment. Réessayez plus tard ou écrivez à police.management@hotmail.com.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Pas de connexion Internet. Vérifiez le réseau, puis réessayez.";
    return m;
  }
  async function copier(texte) {
    try { await navigator.clipboard.writeText(texte); toast("Copié"); }
    catch { toast("Copie impossible sur cet appareil"); }
  }

  /* ---------------- Authentification ---------------- */
  function ongletAuth(nom) {
    $$(".onglets-auth button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.auth === nom)));
    $("#form-connexion").hidden = nom !== "connexion";
    $("#form-demande").hidden = nom !== "demande";
    $("#form-code").hidden = true;
    messageAuth("");
  }
  $$(".onglets-auth button").forEach((b) => b.addEventListener("click", () => ongletAuth(b.dataset.auth)));

  const urlRetour = () => location.origin + location.pathname;

  $("#form-connexion").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter || $("#form-connexion .btn-principal");
    btn.disabled = true;
    messageAuth("");
    const { error } = await sb.auth.signInWithPassword({
      email: $("#cx-courriel").value.trim().toLowerCase(),
      password: $("#cx-mdp").value,
    });
    btn.disabled = false;
    if (error) messageAuth(traduireErreur(error), "erreur");
    $("#btn-renvoyer").hidden = !(error && /Email not confirmed/i.test(error.message || ""));
  });

  // Lien de confirmation expiré ou perdu : on en renvoie un nouveau (l'approbation de l'administrateur confirme aussi le courriel)
  $("#btn-renvoyer").addEventListener("click", async (ev) => {
    const courriel = $("#cx-courriel").value.trim().toLowerCase();
    if (!courriel) return messageAuth("Écrivez votre courriel dans le champ ci-dessus, puis appuyez de nouveau sur « Renvoyer ».", "erreur");
    ev.currentTarget.disabled = true;
    const { error } = await sb.auth.resend({ type: "signup", email: courriel, options: { emailRedirectTo: urlRetour() } });
    ev.currentTarget.disabled = false;
    if (error) return messageAuth(traduireErreur(error), "erreur");
    ouvrirCode("inscription", courriel, "Code de confirmation envoyé. Vérifiez aussi vos courriels indésirables. Si vous ne le recevez pas, votre accès s'ouvrira quand même dès que l'administrateur aura approuvé votre demande.");
  });

  /* Confirmation par code à 6 chiffres plutôt que par lien : les filtres des employeurs
     bloquent ou « ouvrent » souvent les liens des courriels, ce qui les rend inutilisables. */
  let modeCode = "inscription"; // inscription | recuperation | connexion
  function ouvrirCode(mode, courriel, texte) {
    modeCode = mode;
    ongletAuth("connexion");
    $("#form-connexion").hidden = true;
    $("#form-code").hidden = false;
    $("#cd-titre").textContent = mode === "recuperation" ? "Entrez le code pour changer votre mot de passe" : "Entrez le code reçu par courriel";
    $("#cd-courriel").value = courriel || $("#cx-courriel").value.trim().toLowerCase();
    $("#cd-code").value = "";
    $("#btn-renvoyer").hidden = true;
    messageAuth(texte || "", texte ? "ok" : "");
    setTimeout(() => ($("#cd-courriel").value ? $("#cd-code") : $("#cd-courriel")).focus(), 60);
  }
  $("#btn-code").addEventListener("click", () => ouvrirCode("connexion", "", "Entrez votre courriel et le code reçu. Le code ne fonctionne qu'une fois."));
  $("#cd-annuler").addEventListener("click", () => ongletAuth("connexion"));
  $("#cd-code").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 10); });
  $("#form-code").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const courriel = $("#cd-courriel").value.trim().toLowerCase();
    const code = $("#cd-code").value.replace(/\D/g, "");
    if (!courriel || !$("#cd-courriel").checkValidity()) { $("#cd-courriel").focus(); return messageAuth("Écrivez le courriel qui a reçu le code.", "erreur"); }
    if (code.length < 6) { $("#cd-code").focus(); return messageAuth("Le code contient au moins 6 chiffres.", "erreur"); }
    const btn = $("#form-code .btn-principal");
    btn.disabled = true;
    messageAuth("");
    const types = modeCode === "recuperation" ? ["recovery"] : ["email", "signup"];
    if (modeCode === "recuperation") etat.recupMdp = true;
    let res = null;
    for (const type of types) {
      res = await sb.auth.verifyOtp({ email: courriel, token: code, type });
      if (!res.error) break;
    }
    btn.disabled = false;
    if (res.error) { etat.recupMdp = false; $("#cd-code").select(); return messageAuth(traduireErreur(res.error), "erreur"); }
    $("#form-code").hidden = true;
    if (modeCode === "recuperation") { etat.session = res.data.session; formNouveauMdp(); return; }
    messageAuth("Courriel confirmé. Connexion en cours…", "ok");
    if (res.data && res.data.session && (!etat.session || etat.session.user.id !== res.data.session.user.id)) { etat.session = res.data.session; demarrer(); }
  });
  $("#cd-renvoyer").addEventListener("click", async (ev) => {
    const courriel = $("#cd-courriel").value.trim().toLowerCase();
    if (!courriel || !$("#cd-courriel").checkValidity()) { $("#cd-courriel").focus(); return messageAuth("Écrivez votre courriel, puis touchez de nouveau « Renvoyer un code ».", "erreur"); }
    const btn = ev.currentTarget;
    btn.disabled = true;
    const { error } = modeCode === "recuperation"
      ? await sb.auth.resetPasswordForEmail(courriel, { redirectTo: urlRetour() })
      : modeCode === "inscription"
        ? await sb.auth.resend({ type: "signup", email: courriel, options: { emailRedirectTo: urlRetour() } })
        : await sb.auth.signInWithOtp({ email: courriel, options: { shouldCreateUser: false, emailRedirectTo: urlRetour() } });
    setTimeout(() => (btn.disabled = false), 60000);
    if (error) { btn.disabled = false; return messageAuth(traduireErreur(error), "erreur"); }
    messageAuth("Nouveau code envoyé. Seul le plus récent fonctionne. Vérifiez aussi vos courriels indésirables.", "ok");
  });

  // Lien d'invitation d'un collègue : ?invitation=code (préremplit le corps et le poste de la demande d'accès)
  {
    const code = new URLSearchParams(location.search).get("invitation");
    if (code && /^[a-z0-9]{10}$/i.test(code)) {
      try { sessionStorage.setItem("pm-invitation", code.toLowerCase()); } catch { /* facultatif */ }
      history.replaceState(null, "", location.pathname + "#demande");
    }
  }
  const codeInvitation = () => { try { return sessionStorage.getItem("pm-invitation"); } catch { return null; } };
  async function appliquerInvitation() {
    const code = codeInvitation();
    if (!code) return;
    const { data } = await sb.rpc("invitation_info", { p_code: code });
    if (!data || !data.corps) { try { sessionStorage.removeItem("pm-invitation"); } catch { /* facultatif */ } return; }
    const c = $("#dm-corps");
    for (let i = 0; i < 25 && ![...c.options].some((o) => o.value === data.corps); i++) await new Promise((r) => setTimeout(r, 200)); // liste des corps encore en chargement
    if ([...c.options].some((o) => o.value === data.corps)) {
      c.value = data.corps; await majChampPoste("dm");
      const p = $("#dm-poste");
      if (data.unite && [...p.options].some((o) => o.value === data.unite)) p.value = data.unite;
      else if (data.unite) { p.value = AUTRE; majChampAutre("dm"); $("#dm-unite").value = data.unite; }
    }
    const t = $("#dm-invitation");
    t.textContent = `Invitation d'un collègue : ${data.corps}${data.unite ? " · " + data.unite : ""}. Vérifiez votre poste, au besoin.`;
    t.hidden = false;
  }
  setTimeout(() => { if (codeInvitation()) appliquerInvitation().catch(() => {}); }, 400);

  // Retour d'un lien expiré (Supabase ajoute #error_code=otp_expired à l'adresse)
  {
    const h = new URLSearchParams((location.hash || "").replace(/^#/, ""));
    if (h.get("error_code") === "otp_expired" || h.get("error")) {
      history.replaceState(null, "", location.pathname + location.search);
      etat.forcerAuth = true;
      setTimeout(() => {
        montrer("#ecran-auth"); ongletAuth("connexion");
        messageAuth("Ce lien a expiré ou a déjà été utilisé. Écrivez votre courriel ci-dessus et touchez « Recevoir un code de confirmation ». Votre accès s'ouvrira aussi dès que l'administrateur aura approuvé votre demande.", "erreur");
        $("#btn-renvoyer").hidden = false;
      }, 0);
    }
  }

  $("#btn-oubli").addEventListener("click", async () => {
    const courriel = $("#cx-courriel").value.trim().toLowerCase();
    if (!courriel) return messageAuth("Écrivez votre courriel dans le champ ci-dessus, puis appuyez de nouveau sur « Mot de passe oublié ».", "erreur");
    const { error } = await sb.auth.resetPasswordForEmail(courriel, { redirectTo: urlRetour() });
    if (error) return messageAuth(traduireErreur(error), "erreur");
    ouvrirCode("recuperation", courriel, "Si ce courriel a un compte, un code pour choisir un nouveau mot de passe vient d'y être envoyé.");
  });

  $("#form-demande").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const champs = { nom: $("#dm-nom"), grade: $("#dm-grade"), matricule: $("#dm-matricule"), corps: $("#dm-corps"), courriel: $("#dm-courriel"), mdp: $("#dm-mdp") };
    if ($("#dm-corps").value && !$("#dm-poste").value) { $("#dm-poste").focus(); return messageAuth("Choisissez votre unité ou votre poste dans la liste.", "erreur"); }
    if ($("#dm-poste").value === AUTRE && !$("#dm-unite").value.trim()) { $("#dm-unite").focus(); return messageAuth("Précisez votre unité ou votre poste.", "erreur"); }
    for (const [k, el] of Object.entries(champs)) {
      if (!el.value.trim()) { el.focus(); return messageAuth("Remplissez tous les champs obligatoires.", "erreur"); }
      if (k === "courriel" && !el.checkValidity()) { el.focus(); return messageAuth("Le courriel n'est pas valide.", "erreur"); }
    }
    if (champs.mdp.value.length < 10) { champs.mdp.focus(); return messageAuth("Le mot de passe doit contenir au moins 10 caractères.", "erreur"); }
    if (!$("#dm-consent").checked) { $("#dm-consent").focus(); return messageAuth("Pour envoyer la demande, acceptez la politique de confidentialité.", "erreur"); }
    const btn = $("#form-demande .btn-principal");
    btn.disabled = true;
    const { data, error } = await sb.auth.signUp({
      email: champs.courriel.value.trim().toLowerCase(),
      password: champs.mdp.value,
      options: {
        emailRedirectTo: urlRetour(),
        data: {
          nom_complet: champs.nom.value.trim(),
          matricule: champs.matricule.value.trim(),
          grade: champs.grade.value,
          corps_police: champs.corps.value,
          unite: uniteChoisie(),
          consentement_version: VERSION_POLITIQUE,
          partage_poste: false, // partage de l'horaire avec des collègues retiré le 10 décembre 2026
          ...(codeInvitation() ? { invitation: codeInvitation() } : {}),
        },
      },
    });
    btn.disabled = false;
    if (error) return messageAuth(traduireErreur(error), "erreur");
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return messageAuth("Ce courriel a déjà une demande. Utilisez « Connexion ».", "erreur");
    }
    const courrielDemande = champs.courriel.value.trim().toLowerCase();
    $("#form-demande").reset();
    try { sessionStorage.removeItem("pm-invitation"); } catch { /* facultatif */ }
    $("#dm-invitation").hidden = true;
    majChampPoste();
    if (data.session) { ongletAuth("connexion"); messageAuth("Demande envoyée. L'administrateur doit maintenant l'approuver.", "ok"); }
    else ouvrirCode("inscription", courrielDemande, "Demande envoyée. Entrez le code à 6 chiffres que vous venez de recevoir par courriel (vérifiez aussi les indésirables). L'accès s'ouvrira dès que l'administrateur aura approuvé votre demande.");
  });

  /* Menu « Unité / poste » du formulaire d'inscription, selon le corps de police choisi */
  const SQ = "Sûreté du Québec";
  const UNITES_MUNICIPALES = ["Patrouille", "Enquêtes", "Sécurité routière", "Groupe d'intervention", "Soutien opérationnel"];
  const AUTRE = "__autre";
  let listeCorps = null, groupesSQ = null;

  async function corpsParType(type) {
    if (!listeCorps) {
      try { listeCorps = await charger("corps_police.json"); } catch { listeCorps = []; }
    }
    return listeCorps.filter((c) => c.type === type).map((c) => c.nom).sort((x, y) => x.localeCompare(y, "fr"));
  }

  // Unités spécialisées : noms généraux (la liste officielle détaillée n'est pas publiée en données ouvertes)
  const UNITES_SPECIALISEES_SQ = [
    "Centre de gestion des appels", "Crimes majeurs", "Crimes contre la personne", "Crime organisé", "Crimes économiques et produits de la criminalité",
    "Cybercriminalité", "Exploitation sexuelle des enfants sur Internet", "Renseignement criminel", "Surveillance", "Identité judiciaire",
    "Groupe tactique d'intervention", "Unité d'urgence", "Escouade canine", "Patrouille nautique", "Service aérien",
    "Sécurité routière et contrôle autoroutier", "Enquêtes sur les collisions (reconstitution)", "Protection de personnalités",
    "Normes professionnelles", "Formation", "Soutien administratif",
  ];
  // Agents de la paix et autres organisations : unités proposées à l'inscription (même liste dans l'app iPhone/iPad)
  const ORGANISATIONS = {
    "Gendarmerie royale du Canada (GRC)": ["Quartier général de la Division C (Montréal)", "Détachement", "Police fédérale — crimes graves et crime organisé", "Police fédérale — crimes financiers", "Intégrité des frontières", "Sécurité nationale", "Protection de personnalités", "Renseignement criminel", "Soutien opérationnel"],
    "Agence des services frontaliers du Canada (ASFC)": ["Point d'entrée terrestre", "Aéroport", "Port maritime", "Courrier et fret", "Exécution de la loi et renseignement", "Enquêtes criminelles", "Détention de l'immigration"],
    "Service correctionnel du Canada": ["Établissement à sécurité maximale", "Établissement à sécurité moyenne", "Établissement à sécurité minimale", "Établissement à niveaux de sécurité multiples", "Centre régional de réception", "Centre correctionnel communautaire", "Libérations conditionnelles"],
    "Police militaire des Forces armées canadiennes": ["Police militaire d'une base ou d'une escadre", "Service national des enquêtes des Forces canadiennes", "Groupe de la Police militaire des Forces canadiennes"],
    "Constables spéciaux — Sécurité publique Québec": ["Palais de justice", "Assemblée nationale", "Édifices gouvernementaux", "Transport de détenus"],
    "Services correctionnels du Québec": ["Établissement de détention de Montréal (Bordeaux)", "Établissement de détention de Rivière-des-Prairies", "Établissement Leclerc de Laval", "Établissement de détention de Québec", "Établissement de détention de Trois-Rivières", "Établissement de détention de Sherbrooke", "Établissement de détention de Hull", "Établissement de détention de Saint-Jérôme", "Établissement de détention de Sorel-Tracy", "Établissement de détention de Rimouski", "Établissement de détention de Roberval", "Établissement de détention d'Amos", "Établissement de détention de Baie-Comeau", "Établissement de détention de Sept-Îles", "Établissement de détention de New Carlisle", "Établissement de détention de Percé", "Établissement de détention de Havre-Aubert", "Services correctionnels dans la communauté (probation)"],
    "Protection de la faune du Québec": ["Bureau régional de protection de la faune", "Unité spécialisée", "Formation"],
    "Bureau des enquêtes indépendantes (BEI)": ["Enquêtes", "Direction"],
    "Unité permanente anticorruption (UPAC)": ["Enquêtes", "Vérification", "Prévention"],
    "Constables spéciaux — transport et municipal": ["Société de transport de Montréal (STM)", "Réseau de transport de la Capitale (RTC)", "Société de transport de Laval (STL)", "Réseau de transport de Longueuil (RTL)", "exo", "Sécurité municipale (ville)"],
    "Contrôle routier Québec": ["Contrôle sur route", "Poste de contrôle routier", "Enquêtes"],
  };
  const nomBureau = (n) => n.replace(/\s+/g, " ").trim()
    .replace(/^Bureau du /, "").replace(/^Bureau des /, "").replace(/^Bureau de l'/, "").replace(/^Bureau de la /, "")
    .replace(/^./, (c) => c.toUpperCase());

  async function postesSQ() {
    if (groupesSQ) return groupesSQ;
    const [bureaux, postes] = await Promise.all([charger("sq_bureaux.geojson"), charger("sq_postes.geojson")]);
    const qg = new Set(), autoroutiers = new Set(), centres = new Set(), parRegion = {};
    const ajout = (reg, nom) => (parRegion[reg] ||= new Set()).add(nom);
    for (const f of bureaux.features) {
      const p = f.properties, nom = nomBureau(p.NOM_ENT || "");
      if (!nom) continue;
      if (["Grand quartier général", "District", "Région"].includes(p.CAT_UNIT)) qg.add(nom);
      else if (p.CAT_UNIT === "Poste autoroutier") autoroutiers.add(nom);
      else ajout(p.NOM_REG && p.NOM_REG !== "s.o." ? p.NOM_REG : "Autres postes", nom);
    }
    for (const f of postes.features) {
      const p = f.properties;
      if (p.NOM_CS && p.NOM_CS !== "s.o.") centres.add(p.NOM_CS.replace(/\s+/g, " ").trim());
      if (p.NOM_REG && p.NOM_REG !== "s.o." && ![...(parRegion[p.NOM_REG] || [])].some((n) => n.includes(p.NOM_UNIT.replace(/^Poste /, "")))) ajout(p.NOM_REG, p.NOM_UNIT);
    }
    const tri = (set) => [...set].sort((a, b) => a.localeCompare(b, "fr"));
    const ordreQG = (n) => (/^Grand/.test(n) ? 0 : /district/i.test(n) ? 1 : 2);
    groupesSQ = [["Quartiers généraux", [...qg].sort((a, b) => ordreQG(a) - ordreQG(b) || a.localeCompare(b, "fr"))]];
    Object.keys(parRegion).sort((a, b) => (a === "Autres postes") - (b === "Autres postes") || a.localeCompare(b, "fr"))
      .forEach((r) => groupesSQ.push(["Postes — " + r, tri(parRegion[r])]));
    groupesSQ.push(["Postes autoroutiers", tri(autoroutiers)]);
    groupesSQ.push(["Centres de services MRC", tri(centres)]);
    groupesSQ.push(["Unités spécialisées", [...UNITES_SPECIALISEES_SQ].sort((a, b) => a.localeCompare(b, "fr"))]);
    return groupesSQ;
  }
  const opt = (v) => `<option>${esc(v)}</option>`;
  const optAutre = `<option value="${AUTRE}">Autre (préciser)</option>`;

  // p = préfixe du formulaire : "dm" (demande d'accès) ou "mc" (mon compte)
  async function majChampPoste(p = "dm") {
    const corps = $(`#${p}-corps`).value;
    const sel = $(`#${p}-poste`);
    let html = "";
    try {
      if (!corps) html = "";
      else if (corps === SQ) {
        html = (await postesSQ()).map(([r, us]) => `<optgroup label="${esc(r)}">${us.map(opt).join("")}</optgroup>`).join("") +
          `<optgroup label="Autre">${optAutre}</optgroup>`;
      } else if (corps === "Autre corps de police municipal") {
        const noms = (await corpsParType("municipal")).filter((n) => ![...$(`#${p}-corps`).options].some((o) => o.value === n));
        html = noms.map(opt).join("") + optAutre;
      } else if (corps === "Corps de police autochtone") {
        html = (await corpsParType("autochtone")).map(opt).join("") + optAutre;
      } else if (ORGANISATIONS[corps]) {
        html = ORGANISATIONS[corps].map(opt).join("") + optAutre;
      } else if (corps === "Autre") {
        html = optAutre;
      } else {
        html = UNITES_MUNICIPALES.map(opt).join("") + optAutre;
      }
    } catch { html = optAutre; }
    const titre = !corps ? "Choisir le corps d'abord"
      : corps === "Autre corps de police municipal" ? "Choisir le service…"
      : corps === "Corps de police autochtone" ? "Choisir le corps…" : "Choisir…";
    sel.innerHTML = `<option value="">${titre}</option>` + html;
    sel.disabled = !corps;
    if (html === optAutre) sel.value = AUTRE;
    majChampAutre(p);
  }
  function majChampAutre(p = "dm") {
    $(`#${p}-bloc-unite`).hidden = $(`#${p}-poste`).value !== AUTRE;
  }
  function uniteChoisie(p = "dm") {
    const v = $(`#${p}-poste`).value;
    return v === AUTRE ? $(`#${p}-unite`).value.trim() : v;
  }
  for (const p of ["dm", "mc"]) {
    $(`#${p}-corps`).addEventListener("change", () => majChampPoste(p));
    $(`#${p}-poste`).addEventListener("change", () => majChampAutre(p));
  }

  function formNouveauMdp() {
    montrer("#ecran-auth");
    ongletAuth("connexion");
    $("#form-connexion").hidden = true;
    let f = $("#form-mdp");
    if (!f) {
      f = document.createElement("form");
      f.id = "form-mdp";
      f.className = "formulaire";
      f.innerHTML = `<label for="nv-mdp">Nouveau mot de passe (10 caractères minimum)</label>
        <input id="nv-mdp" type="password" autocomplete="new-password" minlength="10" required>
        <button class="btn-principal" type="submit">Enregistrer le mot de passe</button>`;
      $("#form-connexion").after(f);
      f.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const v = $("#nv-mdp").value;
        if (v.length < 10) return messageAuth("Le mot de passe doit contenir au moins 10 caractères.", "erreur");
        const { error } = await sb.auth.updateUser({ password: v });
        if (error) return messageAuth(traduireErreur(error), "erreur");
        f.remove();
        etat.recupMdp = false;
        toast("Mot de passe enregistré");
        demarrer();
      });
    }
    messageAuth("Choisissez votre nouveau mot de passe.", "");
  }

  $$("[data-action='deconnexion']").forEach((b) =>
    b.addEventListener("click", async () => {
      await sb.auth.signOut();
      location.hash = "";
      location.reload();
    })
  );
  $("#btn-reverifier").addEventListener("click", () => demarrer(true));

  /* ---------------- Démarrage ---------------- */
  async function chargerProfil() {
    const { data, error } = await sb.from("profiles").select("*").eq("id", etat.session.user.id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function demarrer(manuel = false) {
    const { data } = await sb.auth.getSession();
    etat.session = data.session;
    if (!etat.session) { montrerAccueilPublic(); return; }
    try {
      etat.profil = await chargerProfil();
    } catch (e) {
      montrer("#ecran-auth");
      messageAuth(traduireErreur(e), "erreur");
      return;
    }
    await verifierCourriel(); // lien du courriel ouvert : compte marqué confirmé, même en attente d'approbation
    if (typeof rendreEtatService === "function") rendreEtatService(); // panne : seul l'administrateur garde l'accès
    const p = etat.profil;
    if (!p || p.statut !== "approuve") {
      const st = p ? p.statut : "en_attente";
      $("#attente-titre").textContent = { refuse: "Demande refusée", bloque: "Compte bloqué" }[st] || "Demande en attente";
      $("#attente-texte").textContent = {
        refuse: "Votre demande d'accès n'a pas été acceptée. Communiquez avec l'administrateur si vous croyez qu'il s'agit d'une erreur.",
        bloque: "L'accès à ce compte a été bloqué par l'administrateur.",
      }[st] || "Votre demande a été reçue. Vous aurez accès dès que l'administrateur l'aura approuvée.";
      $("#attente-details").innerHTML = p
        ? `<dt>Nom</dt><dd>${esc(p.nom_complet || "—")}</dd><dt>Courriel</dt><dd>${esc(p.email)}</dd><dt>Grade</dt><dd>${esc(p.grade || "—")}</dd><dt>Matricule</dt><dd>${esc(p.matricule || "—")}</dd><dt>Corps</dt><dd>${esc(p.corps_police || "—")}</dd>`
        : "";
      montrer("#ecran-attente");
      if (manuel) toast(p && p.statut === "refuse" ? "Demande refusée" : "Toujours en attente");
      return;
    }
    if (p.doit_changer_mdp) { montrer("#ecran-mdp-temp"); $("#mt-mdp").focus(); return; }
    majBarreCompte();
    $("#menu-admin").hidden = p.role !== "admin";
    $("#btn-admin-haut").hidden = p.role !== "admin";
    majOngletConstats();
    if (p.role === "admin") await exigerMfaAdmin();
    if (p.role === "admin") { document.body.classList.add("est-admin"); comptesApprouves().then(() => remplirCorpsAdmin()); }
    montrer("#ecran-app");
    if (p.consentement_version !== VERSION_POLITIQUE) $("#consent-voile").hidden = false;
    chargerAvertissement().finally(afficherAvertissement);
    let depart = (location.hash || "").replace("#", "");
    if (depart.startsWith("annonce=")) { const id = depart.slice(8); depart = "accueil"; setTimeout(() => ouvrirAnnonceParId(id), 600); } // ouverte depuis une notification
    if (depart.startsWith("carte@") || pointPartageEnAttente()) depart = "carte";
    document.body.classList.toggle("est-sq", estSQ() || p.role === "admin");
    document.body.classList.toggle("a-convention", accesConvention());
    if (depart === "convention" && p.role !== "admin") await chargerMaConvention(); else chargerMaConvention();
    signalerActivite();
    afficherVue(["accueil", "csr", "carte", "corps", "meteo", "paie", "horaire", "messages", "compte", "reglages", "aide", "admin", "forum", "idees", "convention", "feuille", "soutien", "apropos", "fonctions", "entreprises", "comparatif", "constats", "statscsr"].includes(depart) && (depart !== "admin" || p.role === "admin") && (depart !== "convention" || accesConvention()) ? depart : "accueil");
    chargerCorps();
    etat.paie = undefined; chargerPaie().catch(() => {});
    compterMessages();
    ecouterMessages();
    verifierAbonnement();
    if (p.role === "admin") { compterAttente(); compterBilanLoi25(); }
  }

  sb.auth.onAuthStateChange((evenement, session) => {
    if (evenement === "PASSWORD_RECOVERY") { etat.session = session; formNouveauMdp(); return; }
    if (evenement === "SIGNED_IN" && etat.recupMdp) return; // code de récupération : on choisit d'abord le mot de passe
    if (evenement === "SIGNED_IN" && (!etat.session || etat.session.user.id !== session.user.id)) { etat.session = session; demarrer(); }
    else if (evenement === "SIGNED_IN" && etat.profil && !etat.profil.courriel_verifie_le) {
      // Lien de confirmation ouvert dans le même navigateur : on débloque sans recharger
      etat.session = session;
      verifierCourriel().then(() => { if (courrielVerifie() && VUES_VERROU.includes(etat.vue)) afficherVue(etat.vue); });
    }
    if (evenement === "SIGNED_OUT") { etat.session = null; favoris.liste = null; favoris.enCours = null; profilsAvatars.clear(); viderCacheFeuille(); montrerAccueilPublic(); }
  });

  /* ---------------- Confirmation du courriel ----------------
     Un policier approuvé entre dans l'app même sans avoir confirmé son courriel,
     mais la carte, le CSR et les territoires restent verrouillés jusqu'à la confirmation. */
  const VUES_VERROU = ["csr", "carte", "corps", "feuille", "constats", "statscsr"];
  const courrielVerifie = () => !!(etat.profil && etat.profil.courriel_verifie_le);
  async function verifierCourriel() {
    if (!etat.profil || etat.profil.courriel_verifie_le) return;
    const { data } = await sb.rpc("verifier_mon_courriel");
    if (typeof data === "string" && data) { etat.profil.courriel_verifie_le = data; toast("Courriel confirmé. Tout est déverrouillé."); }
  }
  function afficherVerrou(nom) {
    $("#verrou-titre").textContent = { csr: "CSR verrouillé", carte: "Carte verrouillée", corps: "Territoires verrouillés" }[nom];
    $("#verrou-courriel").textContent = etat.profil.email;
  }
  $("#verrou-envoyer").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email: etat.profil.email, options: { shouldCreateUser: false, emailRedirectTo: urlRetour() } });
    if (error) { btn.disabled = false; return toast(traduireErreur(error)); }
    $("#verrou-etat").hidden = false;
    $("#verrou-etat").className = "message ok";
    $("#verrou-etat").textContent = `Code envoyé à ${etat.profil.email}. Entrez-le ci-dessous. Vérifiez aussi vos courriels indésirables.`;
    $("#verrou-form-code").hidden = false;
    btn.textContent = "Renvoyer un code";
    $("#verrou-code").focus();
    setTimeout(() => (btn.disabled = false), 60000);
  });
  $("#verrou-code").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 10); });
  $("#verrou-form-code").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const code = $("#verrou-code").value.replace(/\D/g, "");
    const etatMsg = $("#verrou-etat");
    if (code.length < 6) { $("#verrou-code").focus(); etatMsg.className = "message erreur"; etatMsg.textContent = "Le code contient au moins 6 chiffres."; return; }
    const btn = $("#verrou-form-code .btn-principal");
    btn.disabled = true;
    const { error } = await sb.auth.verifyOtp({ email: etat.profil.email, token: code, type: "email" });
    btn.disabled = false;
    if (error) { etatMsg.className = "message erreur"; etatMsg.textContent = traduireErreur(error); $("#verrou-code").select(); return; }
    await verifierCourriel();
    $("#verrou-code").value = "";
    $("#verrou-form-code").hidden = true;
    if (courrielVerifie()) afficherVue(etat.vue);
    else { etatMsg.className = "message"; etatMsg.textContent = "Code accepté. La confirmation peut prendre quelques secondes : touchez « Déjà confirmé ? Vérifier »."; }
  });
  $("#verrou-verifier").addEventListener("click", async () => {
    const frais = await chargerProfil().catch(() => null);
    if (frais) etat.profil = frais;
    await verifierCourriel();
    if (courrielVerifie()) afficherVue(etat.vue);
    else toast("Pas encore confirmé. Demandez un code et entrez-le ici.");
  });

  /* ---------------- Double authentification de l'administrateur (Loi 25 : mesures de sécurité) ----------------
     Une fois activée, la base de données et la fonction admin-comptes exigent une session validée par le code (aal2). */
  const chiffres = (el) => el.addEventListener("input", () => { el.value = el.value.replace(/\D/g, "").slice(0, 6); });
  chiffres($("#mfa-code")); chiffres($("#mc-mfa-code"));
  async function facteurVerifie() {
    const { data } = await sb.auth.mfa.listFactors();
    return ((data && data.totp) || []).find((f) => f.status === "verified") || null;
  }
  function exigerMfaAdmin() {
    return new Promise(async (fini) => {
      try {
        const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
        if (!data || data.nextLevel !== "aal2" || data.currentLevel === "aal2") return fini();
      } catch { return fini(); }
      const voile = $("#mfa-voile");
      voile.hidden = false;
      $("#mfa-code").value = ""; $("#mfa-erreur").hidden = true;
      setTimeout(() => $("#mfa-code").focus(), 80);
      $("#mfa-form").onsubmit = async (ev) => {
        ev.preventDefault();
        const code = $("#mfa-code").value;
        const err = $("#mfa-erreur");
        if (code.length !== 6) { err.textContent = "Le code contient 6 chiffres."; err.hidden = false; return; }
        const f = await facteurVerifie();
        const { error } = f ? await sb.auth.mfa.challengeAndVerify({ factorId: f.id, code }) : { error: new Error("Aucun facteur") };
        if (error) { err.textContent = "Code invalide. Attendez le prochain code et réessayez."; err.hidden = false; $("#mfa-code").select(); return; }
        voile.hidden = true;
        fini();
      };
      $("#mfa-deconnexion").onclick = async () => { voile.hidden = true; await sb.auth.signOut(); };
    });
  }
  let facteurEnCours = null;
  async function majMfaCompte() {
    const estAdm = etat.profil && etat.profil.role === "admin";
    $("#mc-mfa-bloc").hidden = !estAdm;
    if (!estAdm) return;
    const f = await facteurVerifie().catch(() => null);
    $("#mc-mfa-etat").textContent = f
      ? "✓ Activée. Un code de votre app d'authentification est demandé à chaque connexion au compte administrateur."
      : "Protégez le compte administrateur avec un code à 6 chiffres d'une app d'authentification (Google Authenticator, Microsoft Authenticator, 1Password, Mots de passe d'Apple…), en plus du mot de passe.";
    $("#mc-mfa-activer").hidden = !!f || !!facteurEnCours;
    $("#mc-mfa-retirer").hidden = !f;
  }
  $("#mc-mfa-activer").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    // Nettoie une inscription précédente non terminée
    const { data: liste } = await sb.auth.mfa.listFactors();
    for (const f of ((liste && liste.all) || []).filter((x) => x.status !== "verified")) await sb.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
    const { data, error } = await sb.auth.mfa.enroll({ factorType: "totp", friendlyName: "Police Management " + new Date().toISOString().slice(0, 10) });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    facteurEnCours = data.id;
    $("#mc-mfa-qr").src = data.totp.qr_code;
    $("#mc-mfa-cle").textContent = data.totp.secret;
    $("#mc-mfa-inscription").hidden = false;
    btn.hidden = true;
    $("#mc-mfa-code").focus();
  });
  $("#mc-mfa-valider").addEventListener("click", async (ev) => {
    const code = $("#mc-mfa-code").value;
    if (!facteurEnCours || code.length !== 6) return toast("Entrez le code à 6 chiffres de votre app.");
    const btn = ev.currentTarget; btn.disabled = true;
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: facteurEnCours, code });
    btn.disabled = false;
    if (error) return toast("Code invalide. Attendez le prochain code et réessayez.");
    facteurEnCours = null;
    $("#mc-mfa-inscription").hidden = true; $("#mc-mfa-code").value = "";
    toast("Double authentification activée");
    majMfaCompte();
  });
  $("#mc-mfa-retirer").addEventListener("click", async () => {
    if (!confirm("Désactiver la double authentification du compte administrateur ? Le compte sera protégé seulement par le mot de passe.")) return;
    const f = await facteurVerifie();
    if (!f) return majMfaCompte();
    const { error } = await sb.auth.mfa.unenroll({ factorId: f.id });
    if (error) return toast(traduireErreur(error));
    await sb.auth.refreshSession().catch(() => {});
    toast("Double authentification désactivée");
    majMfaCompte();
  });

  /* ---------------- Loi 25 : consentement, nouveautés ---------------- */
  const VERSION_POLITIQUE = "2026.12.04";
  $("#consent-ok").addEventListener("click", async () => {
    const { error } = await sb.rpc("accepter_politique", { p_version: VERSION_POLITIQUE });
    if (error) return toast(traduireErreur(error));
    etat.profil.consentement_version = VERSION_POLITIQUE; etat.profil.consentement_le = new Date().toISOString();
    $("#consent-voile").hidden = true;
    toast("Merci. Votre consentement est enregistré.");
    afficherAvertissement();
  });
  $("#consent-non").addEventListener("click", async () => { $("#consent-voile").hidden = true; await sb.auth.signOut(); });
  function majConsentementReglages() {
    const p = etat.profil;
    $("#rg-consentement").textContent = p && p.consentement_le ? `acceptée le ${new Date(p.consentement_le).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}` : "à accepter";
  }
  // Seulement les nouveautés de la dernière version (remplacer à chaque mise à jour)
  const NOUVEAUTES = [
    { id: "2026-11-27-noms-calendriers", date: "2026-11-27", titre: "Nommez vos calendriers", points: ["Avec un deuxième calendrier, touchez « ✎ Nommer mes calendriers » dans Horaire pour donner un nom à chacun."] },
    { id: "2026-11-27-vue-annee", date: "2026-11-27", titre: "Vue Année dans l'horaire", points: ["Nouveau choix « Année » à côté de Mois : les 12 mois d'un coup d'œil, chaque journée colorée selon votre quart.", "Touchez un mois pour l'ouvrir."] },
    { id: "2026-11-26-constats-classes", date: "2026-11-26", titre: "Constats classés", points: ["L'historique des constats est maintenant classé par catégorie d'infraction (vitesse, cellulaire, ceinture, signalisation…), avec le nombre de constats dans chacune.", "Filtrez par type : tous, nationaux (100400) ou municipaux (100391)."] },
    { id: "2026-11-26-historique-constats", date: "2026-11-26", titre: "Historique des constats", points: ["Le registre des constats s'appelle maintenant « Historique des constats » (Lois, app iPhone et iPad).", "La photo du constat prend seulement le numéro, l'infraction et l'emplacement. Tout le reste est ignoré, et la photo n'est jamais gardée."] },
    { id: "2026-11-26-carres", date: "2026-11-26", titre: "Calendrier plus clair", points: ["Chaque chose de la journée a maintenant son propre carré dans le calendrier : le quart, le temps supplémentaire (X) et ce qui est ajouté en plus.", "Vos événements personnels sont des ronds avec leur première lettre."] },
    { id: "2026-11-26-ts-mon-emploi", date: "2026-11-26", titre: "TS calculé sur votre emploi par défaut", points: ["Pendant un remplacement ou un prêt de service, le temps supplémentaire est maintenant calculé par défaut sur le salaire de votre propre emploi.", "S'il a été fait dans l'emploi remplacé, changez « Fait comme… » dans le TS (Plus d'options)."] },
    { id: "2026-11-26-ts-simple", date: "2026-11-26", titre: "Temps supplémentaire plus simple", points: ["La fiche d'une journée n'a plus d'onglets : tout est sur une seule page.", "Pour le temps supplémentaire, entrez seulement l'heure de début et de fin : l'app trouve si c'est avant ou après votre quart et calcule les heures.", "Les cas particuliers (rappel, temps double, avant et après, disponibilité) sont dans « Plus d'options »."] },
    { id: "2026-11-26-fonctions-liste", date: "2026-11-26", titre: "Fonctionnalités en liste", points: ["La section Entreprises devient « Mes rabais » et « Pour moi » passe en premier.","Les outils sont maintenant présentés en liste groupée, une ligne par outil avec sa description.", "Plus d'outils visibles d'un coup d'œil, moins de défilement."] },
    { id: "2026-11-23-assistant", date: "2026-11-23", titre: "Configurez votre horaire en 3 étapes", points: [
      "Un assistant vous guide : votre rotation (H1 et autres), votre équipe ou votre jour dans le cycle, puis vos heures. Aperçu de vos 14 prochains jours avant d'enregistrer.",
      "Il s'ouvre sur l'accueil tant que votre horaire n'est pas configuré. Ensuite, votre quart du jour s'affiche et vous pouvez activer un rappel avant chaque quart.",
    ] },
    { id: "2026-11-20-semaine", date: "2026-11-20", titre: "Votre semaine commence quand vous voulez", points: [
      "Réglages › Horaire › Début de la semaine : choisissez dimanche ou lundi. Le calendrier, la vue semaine et l'horaire de l'année suivent votre choix.",
    ] },
    { id: "2026-11-19-theme", date: "2026-11-19", titre: "Un seul thème, clair et lumineux", points: [
      "L'app utilise maintenant un seul thème pour tout le monde : Liquid Glass clair.",
      "Le mode Nuit rouge reste offert pour la conduite de nuit : Réglages › Apparence, ou le menu du compte.",
    ] },
    { id: "2026-11-19-carte", date: "2026-11-19", titre: "Une carte plus grande et plus épurée", points: [
      "La carte occupe maintenant tout l'écran : les onglets et la recherche flottent par-dessus.",
      "Le panneau Couches est replié par défaut ; Repère et Mesurer sont devenus des boutons ronds à droite.",
    ] },
    { id: "2026-11-19-notif", date: "2026-11-19", titre: "Notifications améliorées", points: [
      "Choisissez ce que vous recevez : rappels, annonces, échanges de quarts et forum (Réglages › Notifications). Les annonces urgentes arrivent toujours.",
      "Touchez une notification d'annonce pour l'ouvrir directement. Sur Android et ordinateur, l'image de l'annonce s'affiche dans la notification.",
      "Un bouton « Envoyer une notification test » permet de vérifier que tout fonctionne sur votre appareil.",
    ] },
    { id: "2026-11-18-comparatif", date: "2026-11-18", titre: "Comparez les conventions des policiers au Canada", points: [
      "Fonctionnalités › Comparer les conventions : 15 corps de police du Québec et du Canada classés selon le salaire au sommet, la rapidité pour l'atteindre et la retraite, avec 5 pour et 5 contre chacun.",
      "La méthode et les sources sont indiquées. D'autres corps s'ajouteront au fur et à mesure.",
    ] },
    { id: "2026-11-18-h1", date: "2026-11-18", titre: "Horaire hybride H1 : heures corrigées", points: [
      "Les heures de l'horaire H1 suivent maintenant celles des postes MRC : 7 h-16 h, 15 h-0 h et 23 h-8 h en semaine, 7 h-19 h et 19 h-7 h la fin de semaine. Merci au collègue qui nous l'a signalé !",
      "Vous travaillez sur l'autoroute ? Horaire › Modifier ma rotation › activez « Poste autoroutier » pour garder les quarts décalés de 30 minutes (6 h 30, 14 h 30, 18 h 30, 22 h 30).",
    ] },
    { id: "2026-11-18-annee", date: "2026-11-18", titre: "Votre horaire de l'année, à imprimer", points: [
      "Horaire › Horaire de l'année : les 12 mois sur une seule page, en couleurs, avec le total de jours, de soirs, de nuits et de vacances. Imprimez-le ou enregistrez-le en PDF.",
      "L'année imprimée est celle affichée dans le calendrier : avancez jusqu'en janvier pour obtenir l'horaire de l'an prochain.",
    ] },
    { id: "2026-11-17-saison", date: "2026-11-17", titre: "Un décor qui suit les saisons", points: [
      "Des flocons tombent maintenant en arrière-plan pour le temps des Fêtes. Le décor change avec les saisons : feuilles d'érable à l'automne, pétales au printemps, lucioles l'été.",
      "Le décor reste derrière le contenu et se retire tout seul en mode nuit rouge, pour garder votre vision de nuit.",
    ] },
    { id: "2026-11-13-vie-privee", date: "2026-11-13", titre: "Vos renseignements personnels, mieux protégés", points: [
      "Nouveau : Mon compte › Mes données › Télécharger mes données vous remet une copie de tout ce que Police Management garde sur vous.",
      "Les courriels de confirmation et de mot de passe contiennent maintenant un code à 6 chiffres plutôt qu'un lien.",
      "Les polices et les bibliothèques sont hébergées sur notre site : votre adresse IP n'est plus envoyée à Google Fonts.",
      "Certains renseignements anciens (signalements traités, vieux échanges de quarts, demandes non traitées) sont maintenant effacés automatiquement.",
      "La messagerie est retirée. Pour joindre l'administrateur : Réglages › Signaler un problème, ou par courriel.",
    ] },
    { id: "2026-11-10-patrouille", date: "2026-11-10", titre: "Nouveau look : Patrouille", points: [
      "Bleu nuit, bande à damier, touches de gyrophare et tuiles de couleur sur l'accueil.",
      "Les autres styles (Liquid Glass, Nuit rouge, Marine…) restent offerts dans Réglages › Style d'interface.",
    ] },
    { id: "2026-11-10-simple", date: "2026-11-10", titre: "Une app plus simple : 5 onglets, un par besoin", points: [
      "La barre du bas devient Accueil · Horaire · Paie · Terrain · Poste. Chaque fonction a maintenant une seule place.",
      "Paie : votre paie, vos banques, le temps supplémentaire, le compte de dépenses, la retraite et le contrat de travail.",
      "Terrain : les lois, les vitesses, la carte (Où suis-je ?, bornes, qui couvre) et la météo avec Québec 511.",
      "Poste : la feuille et l'horaire du poste, le TS, le forum, les messages et les idées. La pastille rouge compte vos messages non lus.",
      "Accueil : votre journée en un coup d'œil et 4 raccourcis que vous choisissez (touchez « Modifier »).",
      "Rien n'a été retiré : vos données et vos réglages ne changent pas.",
      "La météo vient maintenant d'Environnement Canada (ville de prévision la plus proche). Politique de confidentialité mise à jour en conséquence.",
      "Horaire › Remplacement : nouvelle option « Je remplace un sergent superviseur de relève ». Moins de 4 jours : taux de chef d'équipe de patrouille (17.04 b); 4 jours et plus : taux de sergent gestionnaire + 2,5 % (annexe B, 11.13 b). L'ajustement d'ancienneté s'applique maintenant aussi au taux de remplacement (17.04 a).",
      "Mon compte › Paie (SQ) : « Je suis doté en remplacement (art. 17) ». Inscrivez l'emploi remplacé et les dates : le traitement de remplacement est ajouté à chaque jour travaillé, sans cocher chaque journée. Plus de 30 jours : le temps supplémentaire fait comme sergent est au taux de l'emploi occupé (17.04 d); celui fait comme agent reste à votre taux. Choisissez « Fait comme » sur chaque temps supplémentaire.",
      "Horaire : un élément « ajouté en plus » (temps supp., cour, formation…) se modifie maintenant en tout temps : type, heures, note. Un temps supp. ajouté en plus avec ses heures compte dans Ma paie et la réclamation.",
    ] },
    { id: "2026-11-06-en2", date: "2026-11-06", titre: "English : accueil, horaire, paie et réglages", points: [
      "La version anglaise couvre maintenant l'accueil, l'horaire, la fiche de la journée, la paie, les banques, les réclamations, la retraite, les réglages et la page Bien-être.",
      "En anglais, les dates s'affichent aussi en anglais (November, Monday…).",
      "Les lois, le contrat de travail et les annonces restent en français.",
    ] },
    { id: "2026-11-06-site", date: "2026-11-06", titre: "Signaler un problème, English, et un site plus rapide", points: [
      "Réglages › Signaler un problème : décrivez ce qui ne marche pas, l'administrateur le reçoit avec la section et le type d'appareil.",
      "English (beta) : le site public, la connexion, la demande d'accès, la navigation et le menu sont offerts en anglais (Réglages › Langue).",
      "Ouverture plus rapide : la carte et les images se chargent seulement quand elles servent.",
      "Nouvelle page « À propos », et un bel aperçu quand vous partagez le lien policemanagement.ca.",
    ] },
    { id: "2026-11-06-lois", date: "2026-11-06", titre: "Onglet Lois amélioré", points: [
      "CSR : l'amende prévue s'affiche sous chaque article et dans la fiche, avec un lien vers l'article de sanction (cycliste, conducteur, occupant…).",
      "Les renvois « l'article 397 » sont maintenant des liens : touchez pour ouvrir l'article.",
      "Recherche plus intelligente : « cellulaire », « alcool », « vélo », « trottinette » trouvent aussi les mots du texte de loi.",
      "Codification : chaque article est découpé en alinéas, paragraphes et sous-paragraphes. Touchez « al. 1 », « 4° » ou « a) » pour copier la référence complète (ex. CSR 328 al. 1 par. 4°).",
      "Points d'inaptitude : le nombre de points s'affiche pour chaque infraction du CSR qui en comporte, avec la description officielle (raccourci « Points d'inaptitude »).",
      "Vos derniers articles consultés reviennent en raccourci, et les onglets tiennent sur une seule ligne.",
    ] },
    { id: "2026-11-06-apple-ia", date: "2026-11-06", titre: "Apple Intelligence dans le contrat de travail", points: [
      "App iPhone et iPad, sur un appareil compatible (iOS 26) : le bouton « Expliquer avec Apple Intelligence » explique les clauses trouvées en mots simples.",
      "Tout se fait sur votre appareil : la question n'est envoyée à aucun serveur.",
      "Sur les autres appareils, rien ne change : citations exactes, lecture à voix haute et Claude.",
    ] },
    { id: "2026-11-05-recla", date: "2026-11-05", titre: "Réclamations et retraite", points: [
      "Horaire › Paie et banques : nouvelles sections Temps supp., Dépenses et Retraite (glissez pour les voir).",
      "Temps supp. : chaque période calculée selon l'article 12 (arrondi, majoration, repas, rappel), avec la réclamation du mois en PDF.",
      "Dépenses : inscrivez repas, km, coucher et déboursés au jour le jour. Les taux de l'annexe K sont appliqués et le compte de dépenses du mois sort en PDF.",
      "Retraite (SQ) : date de retraite sans réduction et rente estimée selon les règles du RRMSQ. Votre date de naissance reste sur votre appareil.",
      "Touchez un article (12.09, 21.10…) pour lire la clause du contrat de travail.",
    ] },
    { id: "2026-11-02-nav", date: "2026-11-02", titre: "Une app mieux rangée", points: [
      "Nouvel onglet « Poste » en bas : la feuille de poste, l'horaire du poste et le TS (SQ) et le forum, au même endroit.",
      "Messages : maintenant en haut de l'écran, avec le nombre de messages non lus.",
      "Horaire › Paie et banques, et une tuile « Ma paie » à l'accueil (SQ). Le contrat de travail est aussi accessible depuis Lois.",
      "Noms plus clairs : Frais judiciaires (Lois) et Frais de déplacement (contrat). Nouvelle tuile Bien-être et soutien.",
      "Accueil : touchez la flèche pour réduire Soleil et météo ou Circulation 511.",
    ] },
    { id: "2026-10-28-lot", date: "2026-10-28", titre: "Soleil, météo, échéances et plus", points: [
      "Accueil › Soleil et météo : lever et coucher du soleil, crépuscule civil et météo où vous êtes, avec « Copier pour mon rapport ». Votre position exacte ne quitte pas l'appareil.",
      "Mon compte › Mes échéances : requalification au tir, RCR, permis, formations… avec un rappel jusqu'à 2 mois avant. Elles paraissent aussi dans « À ne pas oublier ».",
      "Mon compte › Inviter un collègue : votre lien personnel ouvre sa demande d'accès avec votre corps et votre poste déjà choisis.",
      "Menu › Bien-être et soutien : La Vigile, le PAE, la ligne de prévention du suicide et Info-Social, en un toucher, en tout temps.",
      "App iPhone : ajoutez votre prochain quart à l'écran d'accueil avec le widget Raccourcis (voir Menu › App).",
    ] },
    { id: "2026-10-24-poste", date: "2026-10-24", titre: "Horaire du poste et temps supplémentaire (SQ)", points: [
      "Deux nouveaux onglets dans Horaire : Poste et TS. Votre horaire personnel ne change pas.",
      "Publier un horaire de travail : prenez l'horaire du poste en photo (en liste ou en grille) et l'app le lit sur votre appareil, puis efface la photo. Vérifiez, ajoutez les heures et publiez : les membres de votre poste sont avisés.",
      "Le TS de l'horaire est offert au poste : inscrivez-vous avec votre matricule. Le mercredi, un membre du poste approuve; les inscrits sont proposés en ordre d'ancienneté.",
      "Si vous obtenez le TS, vous recevez un avis et le quart s'ajoute à votre horaire, avant ou après votre quart s'il y est collé.",
      "TS du poste : tout le temps supplémentaire du poste, mois par mois, avec les matricules retenus. Il reste même quand l'horaire du poste est supprimé, chaque mardi.",
    ] },
    { id: "2026-10-23-constats", date: "2026-10-23", titre: "Registre des constats (app iPhone et iPad)", points: [
      "Nouvel onglet Lois › Constats d'infraction : inscrivez le numéro du constat, le type (100400 ou 100391), la date, l'article du CSR, l'emplacement exact (et votre position GPS) et votre narration.",
      "Retrouvez un constat par son numéro, un article ou un lieu, puis copiez votre narration en un toucher.",
      "Prenez le constat en photo : l'app lit le numéro, le type, la date et l'heure, l'article et le lieu, sur l'appareil. La photo n'est pas conservée, et le nom, l'adresse, la date de naissance, le permis et la plaque sont ignorés.",
      "Tout reste sur votre appareil : fichier chiffré, exclu d'iCloud et protégé par Face ID. Rien n'est envoyé au serveur. Pas offert sur le site web pour l'instant.",
    ] },
    { id: "2026-10-23-ia", date: "2026-10-23", titre: "IA Police Management (SQ)", points: [
      "Posez votre question sur le contrat de travail comme vous la diriez à un collègue (« je me marie, j'ai combien de jours ? », « on m'appelle chez nous pour rentrer »).",
      "L'IA trouve les passages exacts qui répondent et les cite mot pour mot, avec le numéro de clause et la page du PDF. Elle n'écrit jamais ses propres phrases : rien n'est inventé.",
      "Questions de suivi : « et pour un décès ? » garde le sujet de la question précédente. « Écouter la réponse » lit les passages à voix haute.",
    ] },
    { id: "2026-10-23-visite", date: "2026-10-23", titre: "Visite guidée", points: [
      "Une courte visite explique l'app aux nouveaux membres, puis chaque nouvelle section la première fois que vous l'ouvrez.",
      "Revoyez n'importe quelle visite, ou désactivez les explications automatiques, dans Réglages › Visite guidée.",
      "Convention : la recherche comprend mieux les questions de tous les jours (« je me marie », « on m'appelle chez nous », « mon TS en banque »), et Claude reçoit la consigne de répondre seulement à partir du contrat, en citant chaque clause.",
    ] },
    { id: "2026-10-22-c", date: "2026-10-22", titre: "Horaire", points: [
      "Le « + » propose : modifier le quart, planifier le congé des Fêtes ou ajouter un événement.",
      "Nouvel onglet Rémunération dans l'horaire (Statistiques pour les autres corps) : paie, banques, heures du mois et de l'année. La fiche d'une journée a deux onglets : Quart et Temps supp.",
      "Ajoutez du temps supplémentaire avant ET après votre quart (ex. arrivé 2 h plus tôt et resté après un soir), chacun payé ou compensé.",
      "Nouveaux codes : B · Banque de temps, E · Événement familial, P · Congé parental, D · Congé D repris, A · Accident de travail, Y · Libération syndicale, U · Sans traitement, chacun avec son motif selon le contrat.",
      "Congés de plusieurs jours inscrits d'un coup : mariage (7 jours), décès, déménagement, maternité, paternité, adoption.",
      "Plus de 20 modèles de rotation (Pitman, DuPont, 4-3/3-4, Southern swing, 6-2, 5-4/9…) et, pour la SQ, l'horaire hybride H1 avec le choix de l'équipe, plus des gabarits H2, H3, annexe I, 13-15-28, 16-19-35, Alma et 4-3.",
      "Heures facultatives pour une demi-journée de V, H ou B.",
      "Alertes de repos : travail continu de 17 h, plus de 14 h dans la journée, moins de 8 h avant le quart suivant (12.16).",
      "Calendrier abonné : votre horaire dans le Calendrier de l'iPhone, Google Agenda ou Outlook, avec le temps supplémentaire et les dates limites du contrat.",
    ] },
    { date: "2026-10-22", titre: "Paie et temps supplémentaire (Sûreté du Québec)", points: [
      "Paie aux deux semaines dans Horaire › Rémunération › Paie : brut et net, primes de nuit, de soir et de fin de semaine (selon le quart remplacé pour un V ou une maladie), impôts et cotisations 2026, retenues de votre talon.",
      "Temps supplémentaire calculé selon l'art. 12 : taux et demi ou double, arrondi (12.09), heure de repas et indemnité de 6 $ (12.08), repas non pris (12.06), minimums de rappel (12.03, 12.04, annexe I).",
      "Disponibilité de service (art. 13), remplacement temporaire d'un grade supérieur (17.04), allocations régionales (art. 18), allocation vestimentaire (19.01), repas de nuit (21.07).",
      "Absences sans traitement déduites de la paie; congés payés par le RQAP ou la CNESST signalés.",
    ] },
    { date: "2026-10-22", titre: "Banques et dates limites (Sûreté du Québec)", points: [
      "Mes banques en jours et heures, comme vos soldes officiels : vacances, fériés, maladie (avec avis de certificat médical), banques de temps de 189 h et 1 040 h, congés D et autres congés de l'année.",
      "Vos soldes, votre rémunération, vos retenues et vos allocations se modifient dans Mon compte.",
      "À l'accueil, « À ne pas oublier » : choix des vacances, demande des Fêtes avant le 31 octobre, fériés et vacances à prendre, changement d'heure.",
      "Échelle salariale de l'annexe T dans Convention.",
    ] },
    { date: "2026-10-22", titre: "Outils et lois", points: [
      "Convention : calculateur de frais (repas, kilométrage, coucher, annexe K) et délai de grief (art. 31).",
      "Lois : Code criminel, Loi sur le cannabis et Loi réglementant certaines drogues, avec raccourcis.",
      "Accueil : recherche d'un article, d'une municipalité ou d'une section, et entraves Québec 511 du territoire de votre unité, actualisées automatiquement.",
    ] },
    { date: "2026-10-22", titre: "App et service", points: [
      "Bandeau d'état du service : avis d'une panne prévue, et écran d'attente pendant une panne ou une mise à jour des serveurs.",
      "Mode nuit rouge dans le menu du compte, pour la nuit en auto-patrouille.",
      "Les pages ne glissent plus de côté sur iPhone.",
      "App iPhone : « Dis Siri, mon prochain quart dans Police Management ».",
    ] },
  ];
  const cleNouv = (n) => n.id || n.date;
  const dateNouv = (d) => new Date(d + "T12:00").toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" });
  const carteNouv = (n, avecDate = true) => `<article>${avecDate ? `<small>${esc(dateNouv(n.date))}</small>` : ""}
      <b>${esc(n.titre)}</b><ul>${n.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></article>`;
  // Nouveautés : seulement ce qui a été ajouté depuis la dernière visite (sinon, la dernière mise à jour)
  function ouvrirNouveautes() {
    let vu = null; try { vu = localStorage.getItem("pm-nouv-vu"); } catch { /* facultatif */ }
    const i = vu ? NOUVEAUTES.findIndex((n) => cleNouv(n) === vu) : -1;
    let liste = i > 0 ? NOUVEAUTES.slice(0, i) : [];
    if (!liste.length) liste = NOUVEAUTES.filter((n) => n.date === NOUVEAUTES[0].date);
    const dates = [...new Set(liste.map((n) => n.date))];
    $("#nouv-sous-titre").textContent = dates.length === 1 ? `Mise à jour du ${dateNouv(dates[0])}` : `Depuis votre dernière visite · ${dates.length} mises à jour`;
    $("#nouv-liste").innerHTML = liste.map((n) => carteNouv(n, dates.length > 1)).join("");
    $("#nouv-voile").hidden = false;
    try { localStorage.setItem("pm-nouv-vu", NOUVEAUTES[0].id || NOUVEAUTES[0].date); } catch { /* facultatif */ }
  }
  function montrerNouveautesUneFois() {
    let vu = null; try { vu = localStorage.getItem("pm-nouv-vu"); } catch { return; }
    if (vu !== (NOUVEAUTES[0].id || NOUVEAUTES[0].date) && $("#consent-voile").hidden && $("#avert-voile").hidden) ouvrirNouveautes();
  }
  $$("[data-action='nouveautes']").forEach((b) => b.addEventListener("click", ouvrirNouveautes));
  $("#nouv-fermer").addEventListener("click", () => ($("#nouv-voile").hidden = true));
  $("#nouv-historique").addEventListener("click", () => { $("#nouv-voile").hidden = true; afficherVue("apropos"); });
  // À propos : historique complet des mises à jour, regroupé par date
  function rendreAPropos() {
    $("#ap-version").textContent = `Version ${NOUVEAUTES[0].date.replace(/-/g, ".")} · politique de confidentialité ${VERSION_POLITIQUE}`;
    const parDate = new Map();
    NOUVEAUTES.forEach((n) => { if (!parDate.has(n.date)) parDate.set(n.date, []); parDate.get(n.date).push(n); });
    $("#ap-historique").innerHTML = [...parDate].map(([d, ns], k) => `<details class="ap-maj"${k === 0 ? " open" : ""}>
      <summary><b>${esc(dateNouv(d))}</b><small>${ns.length > 1 ? ns.length + " changements" : esc(ns[0].titre)}</small></summary>
      ${ns.map((n) => carteNouv(n, false)).join("")}</details>`).join("");
  }
  $("#nouv-voile").addEventListener("click", (e) => { if (e.target.id === "nouv-voile") e.target.hidden = true; });


  /* ---------------- Avertissement : au plus une fois par 24 h par appareil (de nouveau si le texte change) ---------------- */
  const AVERT_DEFAUT = "Application indépendante : elle n'est affiliée à aucune entreprise ni à aucun corps de police.\nElle peut être utilisée par tous les policiers des corps de police du Canada.\nNe partagez aucune information confidentielle dans cette application.\nLe propriétaire de l'application n'est pas responsable des informations confidentielles qui pourraient y être partagées.\nAucune photo du CRPQ ni aucune donnée sur des civils ne sera tolérée dans l'application.\nLois et table des vitesses : les montants peuvent être inexacts ou non à jour. Vérifiez toujours que les articles et les barèmes sont les bons avant de vous y fier.";
  let texteAvert = AVERT_DEFAUT;
  async function chargerAvertissement() {
    const { data } = await sb.from("parametres_app").select("avertissement").eq("id", 1).maybeSingle();
    if (data && data.avertissement) texteAvert = data.avertissement;
  }
  function afficherAvertissement() {
    if (!etat.profil || etat.profil.statut !== "approuve" || $("#ecran-app").hidden) return;
    if (!$("#consent-voile").hidden) return; // le consentement passe d'abord; l'avertissement suit
    try { if (Date.now() - Number(sessionStorage.getItem("pm-averti") || 0) < 15000) return; } catch { /* facultatif */ } // simple rechargement juste après l'acceptation
    // Une seule fois par 24 h sur cet appareil; de nouveau tout de suite si l'administrateur change le message
    try {
      const v = JSON.parse(localStorage.getItem("pm-averti-24h") || "null");
      if (v && v.t === texteAvert && v.u === etat.profil.id && Date.now() - v.le < 24 * 3600e3) { montrerNouveautesUneFois(); return; }
    } catch { /* facultatif */ }
    $("#avert-lignes").innerHTML = texteAvert.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join("");
    $("#avert-voile").hidden = false;
    setTimeout(() => $("#avert-ok").focus(), 50);
  }
  $("#avert-ok").addEventListener("click", () => {
    $("#avert-voile").hidden = true;
    try { sessionStorage.setItem("pm-averti", String(Date.now())); localStorage.setItem("pm-averti-24h", JSON.stringify({ le: Date.now(), t: texteAvert, u: etat.profil && etat.profil.id })); } catch { /* facultatif */ }
    montrerNouveautesUneFois();
  });
  $("#avert-non").addEventListener("click", async () => { $("#avert-voile").hidden = true; await sb.auth.signOut(); });
  // Retour dans l'app après l'avoir quittée (autre app, autre onglet, écran verrouillé)
  let quitteLe = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { quitteLe = Date.now(); return; }
    if (quitteLe && Date.now() - quitteLe > 15000) chargerAvertissement().finally(afficherAvertissement); // 15 s : évite de l'afficher après un simple choix de photo
  });
  // Administration : modifier le message
  async function rendreAvertAdmin() {
    await chargerAvertissement();
    $("#adm-avert").value = texteAvert;
  }
  $("#adm-avert-defaut").addEventListener("click", () => { $("#adm-avert").value = AVERT_DEFAUT; toast("Texte par défaut remis : touchez « Publier le message »"); });
  $("#adm-avert-ok").addEventListener("click", async () => {
    const t = $("#adm-avert").value.trim();
    if (!t) return toast("Le message ne peut pas être vide");
    const { error } = await sb.from("parametres_app").update({ avertissement: t, modifie_le: new Date().toISOString() }).eq("id", 1);
    if (error) return toast(traduireErreur(error));
    texteAvert = t;
    toast("Message d'avertissement publié pour tous");
  });

  /* ---------------- Convention collective : question à voix haute, clause lue par la voix de l'appareil (membres de la Sûreté du Québec) ----------------
     Police Management trouve les clauses du contrat de travail APPQ, puis les lit à voix haute (synthèse vocale de l'appareil, comme Siri).
     La dictée utilise la reconnaissance vocale du navigateur quand elle existe, sinon le micro du clavier. */
  // Chaque corps de police voit seulement sa propre convention (vérifié par le serveur); l'administrateur voit celle de la SQ par défaut
  const accesConvention = () => !!etat.profil && (etat.profil.role === "admin" || !!etat.convention);
  const conventionSQ = () => !etat.convention || !!etat.convention.sq;
  const lienPdfConvention = (page) => { const c = etat.convention; const url = c ? c.source_url : PDF_CONVENTION; return url ? `${url}#page=${(page || 0) + (c ? c.decalage_page || 0 : 8)}` : ""; };
  // Accueil : cartes Soleil et météo et Circulation 511 repliables (choix gardé sur l'appareil)
  {
    const replies = () => { try { return JSON.parse(localStorage.getItem("pm-replie") || "[]"); } catch { return []; } };
    const appliquer = () => { const r = replies(); $$("[data-replier]").forEach((b) => { const sec = $("#ac-" + b.dataset.replier); const ferme = r.includes(b.dataset.replier); if (sec) sec.classList.toggle("replie", ferme); b.setAttribute("aria-expanded", String(!ferme)); }); };
    $$("[data-replier]").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.replier, r = replies(), n = r.includes(k) ? r.filter((x) => x !== k) : [...r, k];
      try { localStorage.setItem("pm-replie", JSON.stringify(n)); } catch { /* facultatif */ }
      appliquer();
    }));
    appliquer();
  }
  // Dernière activité (pour « Dernière connexion » dans l'administration) : à l'ouverture et au retour dans l'app
  let derniereActivite = 0;
  function signalerActivite() {
    if (!etat.profil || Date.now() - derniereActivite < 10 * 60e3) return;
    derniereActivite = Date.now();
    sb.rpc("signaler_activite").then(() => {}, () => {});
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") signalerActivite(); });
  async function chargerMaConvention() {
    try { const { data } = await sb.rpc("ma_convention"); etat.convention = data || null; } catch { etat.convention = null; }
    document.body.classList.toggle("a-convention", accesConvention());
  }
  const PDF_CONVENTION = "https://www.sq.gouv.qc.ca/wp-content/uploads/2026/02/2025-01-23-contrat-travail-sq.pdf";
  const cv = { fil: (() => { try { return JSON.parse(sessionStorage.getItem("pm-convention3") || "[]"); } catch { return []; } })(), enCours: false, lecture: null, vocal: false };
  const sauverFilCv = () => { try { sessionStorage.setItem("pm-convention3", JSON.stringify(cv.fil.slice(-10))); } catch { /* facultatif */ } };
  // Apple Intelligence (app iPhone et iPad, iOS 26, appareil compatible) : explication sur l'appareil, rien n'est envoyé à un serveur
  const pontIA = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ia;
  cv.appleIA = null; // null = pas encore vérifié, false = non offert, true = offert
  async function verifierAppleIA() {
    if (!pontIA) { cv.appleIA = false; return; }
    try { const r = await pontIA.postMessage({ action: "etat" }); cv.appleIA = !!(r && r.disponible); }
    catch { cv.appleIA = false; }
    rendreConvention();
  }
  async function expliquerAppleIA(k) {
    const m = cv.fil[k];
    if (!m || m.appleEnCours || !pontIA) return;
    const ia = m.ia || repondreIA(m.question, m.extraits || [], null);
    // Clauses complètes, en commençant par celles que l'IA Police Management a citées
    const citees = new Set(ia.ok ? ia.citations.map((c) => c.article) : []);
    const ordre = [...(m.extraits || [])].sort((x, y) => (citees.has(y.article) ? 1 : 0) - (citees.has(x.article) ? 1 : 0));
    const clauses = ordre.slice(0, 3).map((e) => ({ num: nomClause(e).replace(/, p\. \d+/, "").slice(0, 60), texte: String(e.texte).slice(0, 1500) }));
    m.appleEnCours = true; m.appleErreur = null; rendreConvention();
    try {
      const r = await pontIA.postMessage({ action: "expliquer", question: m.question.slice(0, 500), clauses });
      m.apple = String(r || "").trim() || null;
      if (!m.apple) m.appleErreur = "Apple Intelligence n'a pas donné de réponse. Réessayez ou utilisez Claude.";
    } catch (e) {
      m.appleErreur = String(e && e.message || e || "").includes("indisponible") ? "Apple Intelligence n'est pas disponible en ce moment sur cet appareil (vérifiez qu'il est activé dans Réglages › Apple Intelligence et Siri)." : "Apple Intelligence n'a pas pu répondre à cette question. Essayez de la reformuler ou utilisez Claude.";
    }
    m.appleEnCours = false; sauverFilCv(); rendreConvention();
  }
  const nomClause = (e) => (/^Annexe/.test(e.article || "") ? e.article : "clause " + (e.article || "?")) + (e.page ? `, p. ${e.page}` : "");
  const voixPossible = () => "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const Reconnaissance = window.SpeechRecognition || window.webkitSpeechRecognition;

  // Texte à lire : la clause la plus pertinente, nettoyée pour l'oreille (« un (1) an » → « un an »)
  function texteALire(extraits) {
    if (!extraits.length) return "Je n'ai trouvé aucune clause pour cette question. Essayez avec d'autres mots.";
    const e = extraits[0];
    let t = (e.texte || "").replace(/\s+/g, " ").replace(/\s\(\d+(?:[.,]\d+)?\)/g, "").replace(/^\d{1,2}\.\d{2}\s*/, "").trim();
    if (t.length > 650) { const coupe = t.slice(0, 650); const fin = Math.max(coupe.lastIndexOf(". "), coupe.lastIndexOf("; ")); t = (fin > 250 ? coupe.slice(0, fin + 1) : coupe) + " …"; }
    const lieu = /^Annexe/.test(e.article || "") ? e.article : "la clause " + (e.article || "");
    const autres = extraits.slice(1, 4).map((x) => (/^Annexe/.test(x.article || "") ? x.article : x.article)).filter(Boolean);
    return `Selon ${lieu} du contrat de travail${e.page ? ", page " + e.page : ""}. ${t}${autres.length ? ` Voir aussi : ${autres.join(", ")}.` : ""}`;
  }
  function voixFrancaise() {
    const v = speechSynthesis.getVoices();
    return v.find((x) => /^fr[-_]CA/i.test(x.lang)) || v.find((x) => /^fr/i.test(x.lang)) || null;
  }
  function arreterLecture() { if (voixPossible()) speechSynthesis.cancel(); cv.lecture = null; majBoutonsLecture(); }
  function lire(k) {
    if (!voixPossible()) return toast("La lecture à voix haute n'est pas offerte sur cet appareil.");
    if (cv.lecture === k) return arreterLecture();
    speechSynthesis.cancel();
    const m = cv.fil[k];
    const ia = m.ia || repondreIA(m.question, m.extraits || [], null);
    const parle = m.apple || m.claude;
    const u = new SpeechSynthesisUtterance(parle ? parle.replace(/\*\*/g, "").replace(/^\s*[-•*]\s+/gm, "") : ia.ok ? texteReponseIA(ia) : texteALire(m.extraits || []));
    u.lang = "fr-CA";
    const v = voixFrancaise(); if (v) u.voice = v;
    u.rate = 1;
    u.onend = u.onerror = () => { if (cv.lecture === k) { cv.lecture = null; majBoutonsLecture(); } };
    cv.lecture = k;
    speechSynthesis.speak(u);
    majBoutonsLecture();
  }
  function majBoutonsLecture() {
    $$("[data-cv-lire]").forEach((b) => {
      const actif = cv.lecture === Number(b.dataset.cvLire);
      b.innerHTML = actif ? `${ICONE_STOP}Arrêter` : `${ICONE_HP}Écouter la réponse`;
      b.classList.toggle("actif", actif);
    });
  }
  // Texte envoyé à Claude (le policier utilise son propre compte). « court » : pour le lien claude.ai/new?q= (longueur limitée).
  function promptClaude(question, extraits, court) {
    const cvi = etat.convention || { corps: "Sûreté du Québec", titre: "Contrat de travail entre le gouvernement du Québec et l'APPQ", periode: "2022-2028", source_url: PDF_CONVENTION };
    const tete = `Je suis membre de ${cvi.corps}. Réponds à ma question UNIQUEMENT à partir des extraits ci-dessous de ma convention collective (${cvi.titre}${cvi.periode ? ", " + cvi.periode : ""}).${cvi.source_url ? ` Texte officiel (PDF) : ${cvi.source_url}` : ""}

Règles strictes :
1. N'utilise aucune autre source ni connaissance générale. N'invente aucun chiffre, montant, délai, pourcentage ni numéro de clause.
2. Chaque affirmation cite sa clause entre crochets, par exemple [25.01].
3. Si les extraits ne permettent pas de répondre (ou sont coupés « … »), écris « Le contrat ne le précise pas dans ces extraits » et indique la clause à vérifier ou de s'adresser à mon association syndicale ou à mon gestionnaire. Ne devine pas.
4. Si ma question est ambiguë, pose-moi une seule question de précision avant de répondre.
5. Format : la réponse directe en une ou deux phrases, puis les détails et conditions, puis « Clauses : » avec la liste.
6. Termine par : « Ce n'est pas un avis juridique. »

Question : ${question}

`;
    const liste = extraits.length ? `Clauses trouvées : ${extraits.map(nomClause).join(" ; ")}\n\n` : "";
    let corps = "Extraits du contrat :\n";
    for (const e of extraits) {
      const brut = (e.texte || "").replace(/\s+/g, " ").trim();
      const bloc = `\n[${nomClause(e)}] ${court ? brut.slice(0, 600) + (brut.length > 600 ? "…" : "") : brut}\n`;
      if (court && encodeURIComponent(tete + liste + corps + bloc).length > 6500) break;
      corps += bloc;
    }
    return tete + liste + (extraits.length ? corps : "");
  }
  // Mise en forme légère des réponses de Claude : gras, listes, paragraphes (le texte est d'abord échappé)
  function mdSimple(t) {
    const lignes = esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").split("\n");
    let html = "", liste = null;
    for (const l of lignes) {
      const m = l.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
      if (m) { if (!liste) { liste = /^\s*\d/.test(l) ? "ol" : "ul"; html += `<${liste}>`; } html += `<li>${m[1]}</li>`; continue; }
      if (liste) { html += `</${liste}>`; liste = null; }
      if (l.trim()) html += `<p>${l.replace(/^#+\s*/, "")}</p>`;
    }
    if (liste) html += `</${liste}>`;
    return html;
  }
  // Claude répond directement dans Police Management (fonction ia-convention, clé API de Police Management)
  async function demanderClaude(k) {
    const m = cv.fil[k];
    if (!m || m.claudeEnCours) return;
    reveillerVoix();
    m.claudeEnCours = true; m.claudeErreur = null; m.claudeLien = false;
    rendreConvention();
    const historique = [];
    cv.fil.slice(0, k).forEach((x) => { if (x.role === "resultat" && x.claude) historique.push({ role: "user", contenu: x.question }, { role: "assistant", contenu: x.claude }); });
    const { data, error } = await sb.functions.invoke("ia-convention", { body: { question: m.question, historique: historique.slice(-6) } });
    m.claudeEnCours = false;
    if (error || !data || data.erreur) {
      let j = data || null;
      try { if (error && error.context) j = await error.context.json(); } catch { /* message par défaut */ }
      m.claudeErreur = (j && j.erreur) || "Claude n'a pas pu répondre. Réessayez plus tard.";
      m.claudeLien = !!(j && (j.code === "non_active" || j.code === "limite"));
    } else {
      m.claude = data.reponse;
      if (data.restantes != null) toast(`${data.restantes} question${data.restantes > 1 ? "s" : ""} à Claude restante${data.restantes > 1 ? "s" : ""} aujourd'hui`);
    }
    sauverFilCv();
    rendreConvention();
    if (m.claude && cv.vocalClaude) lire(k);
  }
  const lienClaude = (texte) => "https://claude.ai/new?q=" + encodeURIComponent(texte);
  const ICONE_APPLE_IA = '<svg class="ic-apple-ia" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><defs><linearGradient id="gAppleIA" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF9F0A"/><stop offset=".35" stop-color="#FF375F"/><stop offset=".7" stop-color="#BF5AF2"/><stop offset="1" stop-color="#0A84FF"/></linearGradient></defs><path fill="url(#gAppleIA)" d="M12 2c.6 4.6 2.9 7.2 8 8-5.1.8-7.4 3.4-8 8-.6-4.6-2.9-7.2-8-8 5.1-.8 7.4-3.4 8-8z"/><circle cx="19" cy="4.5" r="1.6" fill="url(#gAppleIA)"/></svg>';
  const ICONE_CLAUDE = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 2.5l1.6 6.1 5.6-2.9-3.9 4.9 6.2 1.4-6.2 1.4 3.9 4.9-5.6-2.9L12 21.5l-1.6-6.1-5.6 2.9 3.9-4.9L2.5 12l6.2-1.4L4.8 5.7l5.6 2.9z" fill="currentColor"/></svg>`;
  const ICONE_IA = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" fill="currentColor"/><path d="M18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="currentColor"/></svg>`;
  const ICONE_HP = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
  const ICONE_STOP = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>`;

  /* ---------------- IA Police Management : réponses extraites mot pour mot du contrat ----------------
     Comprend la question (sujets, synonymes, type de question), découpe les clauses trouvées en phrases et alinéas,
     et cite les passages qui répondent. Aucune phrase n'est générée : rien ne peut être inventé. */
  const IA_SYNONYMES = [
    [/(mari|noce|epous|union civile)/, "mariage union civile"],
    [/(deces|funerail|enterrement|\bmort|decede)/, "deces funerailles"],
    [/(blonde|chum|femme|conjoint|epoux|mari\b)/, "conjoint"],
    [/(pere|mere|parent)\b/, "pere mere"],
    [/(enfant|fils|fille|bebe)/, "enfant fils fille"],
    [/(accouch|naissance|bebe|enceinte|grossesse)/, "naissance accouchement maternite paternite"],
    [/(paternit)/, "paternite naissance enfant"],
    [/(maternit)/, "maternite grossesse accouchement"],
    [/(adopt)/, "adoption enfant"],
    [/\bts\b|temps supp|heures? supp|overtime/, "temps supplementaire"],
    [/(rappel|appel(le|e)? (a|chez)|rentrer|rappele)/, "rappel revenir travail requis"],
    [/(banque|compens|en temps)/, "banque temps accumuler"],
    [/(payer|paye|paie|argent|cash|monnayer)/, "paye taux traitement"],
    [/(vacance)/, "vacances annuelles"],
    [/(ferie)/, "conges feries"],
    [/(fetes|noel|jour de l an)/, "periode fetes"],
    [/(malad|malade|certificat|billet|medecin)/, "maladie certificat medical absence"],
    [/(prime)/, "prime"],
    [/\bnuit/, "nuit prime"], [/\bsoir/, "soir prime"], [/(fin de semaine|weekend|samedi|dimanche)/, "fin semaine samedi dimanche"],
    [/(salaire|echelle|echelon|augmentation|gagne)/, "traitement echelle salariale"],
    [/(repas|manger|diner|souper|dejeuner)/, "repas frais"],
    [/(kilometr|\bkm\b|millage|char|voiture perso)/, "kilometre vehicule personnel"],
    [/(hotel|coucher|dormir)/, "coucher hebergement"],
    [/(demenag)/, "demenagement"],
    [/(disponib|pagette|garde)/, "disponibilite service"],
    [/(grief|contester|plainte)/, "grief"],
    [/(suspen|disciplin|reprimande|sanction)/, "discipline mesure suspension"],
    [/(uniforme|linge|vetement|botte)/, "tenue vestimentaire uniforme"],
    [/(sans solde|sans traitement|sans paye)/, "sans traitement"],
    [/(cour|temoign|subpoena)/, "cour temoigner assignation"],
    [/(horaire|rotation|releve|quart|cycle)/, "releve horaire travail"],
    [/(remplac|interim|acting)/, "remplacement temporaire"],
    [/(delai|combien de temps pour|date limite|avant quand)/, "delai jours suivant"],
    [/(retraite)/, "retraite"],
    [/(accident|blesse|cnesst|lesion)/, "accident travail lesion"],
    [/(formation|cours\b)/, "formation"],
    [/(promotion|grade)/, "promotion"],
  ];
  const IA_VIDES = new Set("les des une un le la de du au aux et ou en a à pour par sur dans avec est sont que qui quoi quel quelle quels quelles comment combien quand est-ce ce cet cette ces se sa son ses mon ma mes ton ta tes notre votre vos leur leurs je tu il elle on nous vous ils elles me te lui y si ne pas plus moins tres peu fait faire peut peux doit dois veux avoir etre suis es ai as avez ont droit membre jour jours heure heures ca cela ceci alors donc mais aussi tout tous toute toutes chez quoi oui non bien la-bas".split(" "));
  const normIA = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’']/g, " ");
  function racine(m) {
    m = m.replace(/(ements|ement|ations|ation|ements|ments|ment|euses|euse|eux|ives|ive|ites|ite|aux|ees|ee|es|er|ez|ent|e|s|x)$/, "");
    return m.slice(0, 6);
  }
  function motsIA(t) { return (normIA(t).match(/[a-z0-9]+/g) || []).filter((m) => (m.length > 2 || /^\d+$/.test(m)) && !IA_VIDES.has(m)).map(racine); }
  const IA_NOMBRE = /\(\s*\d[\d\s,½]*\)|\b\d+(?:[,.]\d+)?\s*(?:%|\$|h\b|heures?|jours?|semaines?|mois|ans?|minutes?)|\b(?:une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|douze|quinze|vingt|trente)\s+\(?\d*\)?\s*(?:heures?|jours?|semaines?|mois|ans?)/i;
  // Découpe une clause en passages (phrases et alinéas a), b)…), en gardant la phrase d'introduction des listes
  function decouperClause(e) {
    const brut = (e.texte || "").replace(/^\s*\d+\.\d+\s*/, "").replace(/\r/g, "");
    const lignes = brut.split("\n");
    let txt = "";
    for (const l of lignes) {
      const ls = l.trim();
      if (!ls) continue;
      txt += (/^(?:[a-z]|[ivx]+|\d{1,2})\)\s/.test(ls) ? "\n" : txt && !txt.endsWith("\n") ? " " : "") + ls;
    }
    const blocs = txt.split("\n");
    const passages = [];
    let intro = "";
    for (const b of blocs) {
      const m = b.match(/^((?:[a-z]|[ivx]+|\d{1,2})\))\s+(.*)$/);
      if (m) {
        // l'alinéa peut se terminer par une phrase qui n'en fait plus partie (ex. « Aux fins du présent article… »)
        const parts = m[2].split(/(?<=[;.])\s+(?=[A-ZÀ-Ý«])/);
        passages.push({ marque: m[1], intro, texte: parts[0] });
        for (const p of parts.slice(1)) passages.push({ marque: m[1], intro: "", texte: p, suite: true });
        continue;
      }
      const phrases = b.split(/(?<=[.;])\s+(?=[A-ZÀ-Ý«])/);
      for (const p of phrases) {
        passages.push({ marque: "", intro: "", texte: p });
        if (/:\s*$/.test(p)) intro = p;
      }
    }
    return passages.filter((p) => p.texte && p.texte.length > 12).map((p) => ({ ...p, clause: e }));
  }
  const mots_synonymes = (qn) => IA_SYNONYMES.filter(([re]) => re.test(qn)).map(([, m]) => m).join(" ");
  function repondreIA(question, extraits, precedente) {
    const qn = normIA(question);
    let mq = motsIA(question);
    // Les mots familiers traduits par un synonyme (« rentrer » → rappel) ne comptent plus dans ce qui doit être trouvé
    const remplaces = new Set();
    for (const [re, mots] of IA_SYNONYMES) if (re.test(qn)) {
      mq = mq.concat(motsIA(mots));
      for (const w of qn.match(/[a-z0-9]+/g) || []) if (w.length > 2 && re.test(w)) remplaces.add(racine(w));
    }
    for (const m of motsIA(mots_synonymes(qn))) remplaces.delete(m);
    // Question de suivi courte (« et pour un décès ? ») : on garde le contexte de la question précédente, avec moins de poids
    const suivi = precedente && (motsIA(question).length <= 2 || /^\s*(et|pis|puis|pour)\b/.test(qn));
    const mqPrec = suivi ? motsIA(precedente) : [];
    const cles = new Set(mq);
    if (!cles.size && !mqPrec.length) return { ok: false, citations: [] };
    const passages = [];
    extraits.forEach((e, rang) => decouperClause(e).forEach((p) => passages.push({ ...p, rang })));
    if (!passages.length) return { ok: false, citations: [] };
    // Poids des mots : rares dans les passages = plus importants
    const df = new Map();
    // Le titre de l'article (ex. « Vacances annuelles ») compte aussi pour chacun de ses passages
    const motsP = passages.map((p) => new Set(motsIA(p.intro + " " + p.texte + " " + (p.clause.titre || "").replace(/^(Article|Annexe)\s+\S+\s+—\s*/, ""))));
    const nombresQ = (qn.match(/\b\d+\b/g) || []);
    motsP.forEach((s) => s.forEach((m) => df.set(m, (df.get(m) || 0) + 1)));
    const idf = (m) => Math.log(1 + passages.length / (1 + (df.get(m) || 0)));
    const veutNombre = /(combien|nombre|duree|long|taux|montant|pourcentage|maximum|minimum|\bmax\b|\bmin\b)/.test(qn);
    const veutDelai = /(quand|delai|avant|date|limite|jusqu)/.test(qn);
    const veutDroit = /(peux|peut|droit|permis|est-ce que|ai-je|oblig|dois)/.test(qn);
    // Un mot absent de tous les passages compte à moitié : il peut s'agir d'une formulation différente
    const totalQ = [...cles].filter((m) => !remplaces.has(m)).reduce((s, m) => s + idf(m) * (df.get(m) ? 1 : 0.5), 0) || 1;
    let meilleur = 0;
    for (let i = 0; i < passages.length; i++) {
      const p = passages[i], s = motsP[i];
      let pts = 0, trouves = [];
      for (const m of cles) if (s.has(m)) { pts += idf(m); trouves.push(m); }
      for (const m of mqPrec) if (s.has(m) && !cles.has(m)) pts += idf(m) * 0.35;
      const couverture = pts / totalQ;
      let score = couverture;
      if (veutNombre && IA_NOMBRE.test(p.texte)) score *= 1.35;
      if (nombresQ.some((n) => new RegExp("\\(" + n + "\\)|\\b" + n + "\\b").test(p.texte))) score *= 1.5; // même nombre que dans la question (ex. 6 ans)
      if (veutDelai && /(au plus tard|jours? suivant|avant le|dans les|delai|délai)/i.test(p.texte)) score *= 1.3;
      if (veutDroit && /(a droit|peut |est autoris|doit )/i.test(p.texte)) score *= 1.15;
      score *= 1 + 0.25 * (1 - p.rang / Math.max(1, extraits.length)); // clauses mieux classées par la recherche
      score /= Math.pow(Math.max(1, p.texte.length / 260), 0.35); // les passages courts et précis d'abord
      p.score = score; p.couverture = couverture; p.trouves = trouves;
      if (score > meilleur) meilleur = score;
    }
    const tries = passages.filter((p) => p.score > 0).sort((a, b) => b.score - a.score);
    const choisis = [];
    for (const p of tries) {
      if (choisis.length >= 3 || p.score < meilleur * 0.55) break;
      if (choisis.some((c) => c.clause === p.clause && c.marque === p.marque && !p.marque === !c.marque && c.texte === p.texte)) continue;
      choisis.push(p);
    }
    const ok = !!choisis.length && choisis[0].couverture >= 0.34;
    const surligner = new Set(choisis.flatMap((c) => c.trouves));
    return {
      ok,
      citations: (ok ? choisis : []).map((c) => ({
        article: c.clause.article, page: c.clause.page, marque: c.marque, intro: c.marque && c.intro ? c.intro : "",
        texte: c.texte, mots: [...surligner],
      })),
    };
  }
  // Met en évidence les mots de la question dans une citation (le texte est d'abord échappé)
  function surlignerIA(t, mots) {
    const set = new Set(mots);
    return esc(t).replace(/[A-Za-zÀ-ÿ0-9]+/g, (w) => ((w.length > 2 || /^\d+$/.test(w)) && set.has(racine(normIA(w))) ? `<mark>${w}</mark>` : w));
  }
  const nomCitation = (c) => (/^Annexe/.test(c.article || "") ? c.article : "clause " + (c.article || "?")) + (c.marque ? " " + c.marque : "") + (c.page ? `, p. ${c.page}` : "");
  const texteReponseIA = (r) => r.ok ? "Selon le contrat. " + r.citations.map((c) => `${nomCitation(c).replace(/, p\. \d+/, "")} : ${c.intro ? c.intro + " " : ""}${c.texte}`).join(" ") : "";

  function rendreConvention() {
    const el = $("#cv-fil");
    el.innerHTML = cv.fil.map((m, k) => {
      if (m.role === "user") return `<div class="bulle moi cv-q"><span class="bulle-txt">${esc(m.question)}</span></div>`;
      if (m.erreur) return `<article class="panneau cv-r cv-erreur"><p>${esc(m.erreur)}</p></article>`;
      const ex = m.extraits || [];
      const ia = m.ia || (ex.length ? repondreIA(m.question, ex, null) : { ok: false, citations: [] });
      const blocIA = `<section class="cv-ia${ia.ok ? "" : " cv-ia-vide"}">
          <p class="cv-ia-tete">${ICONE_IA}<b>IA Police Management</b></p>
          ${ia.ok ? `<p class="cv-ia-intro">Voici ce que dit le contrat :</p>` + ia.citations.map((c) => `<blockquote class="cv-citation">
              ${c.intro ? `<p class="cv-cit-intro">${esc(c.intro)}</p>` : ""}<p>${surlignerIA(c.texte, c.mots)}</p>
              <cite><span class="cv-num">${esc(nomCitation(c))}</span> ${lienPdfConvention(c.page) ? `<a href="${lienPdfConvention(c.page)}" target="_blank" rel="noopener">PDF ↗</a>` : ""}</cite></blockquote>`).join("")
            : `<p>Je n'ai pas trouvé de passage du contrat qui répond clairement à cette question. ${ex.length ? "Voici les clauses les plus proches : précisez votre question ou consultez-les ci-dessous." : ""} Je ne réponds jamais au-delà du texte du contrat.</p>`}
          <p class="aide">Citations exactes du contrat, sans reformulation. Lisez la clause complète pour les exceptions.</p>
        </section>`;
      return `<article class="panneau cv-r">
        ${ex.length ? `${blocIA}${m.apple ? `<section class="cv-reponse-claude cv-apple"><p class="cv-claude-tete">${ICONE_APPLE_IA}<b>Explication d'Apple Intelligence</b></p>${mdSimple(m.apple)}<p class="aide">Générée sur votre appareil à partir des clauses citées ci-dessus, sans rien envoyer à un serveur. L'IA peut se tromper : la clause citée fait foi.</p></section>` : ""}
          ${m.appleErreur ? `<p class="cv-claude-err">${esc(m.appleErreur)}</p>` : ""}
          <div class="cv-claude">${cv.appleIA && !m.apple ? `<button type="button" class="btn-principal cv-btn-apple" data-cv-apple="${k}" ${m.appleEnCours ? "disabled" : ""}>${ICONE_APPLE_IA}${m.appleEnCours ? "Apple Intelligence réfléchit…" : "Expliquer avec Apple Intelligence"}</button>` : ""}<button type="button" class="btn-principal cv-btn-voix" data-cv-lire="${k}"></button>
          <a class="btn-secondaire cv-btn-claude" href="${esc(lienClaude(promptClaude(m.question, ex, true)))}" target="_blank" rel="noopener">${ICONE_CLAUDE}Expliquer avec Claude</a>
          <button type="button" class="btn-secondaire" data-cv-copier="${k}">Copier pour Claude</button></div>
        <p class="aide">Besoin d'une explication en vos mots ? Claude s'ouvre avec votre question et les clauses, avec la consigne de répondre seulement à partir du contrat (votre compte Claude gratuit suffit).</p>
        <details class="cv-clauses"><summary>Voir les ${ex.length} clause${ex.length > 1 ? "s" : ""} trouvée${ex.length > 1 ? "s" : ""}</summary>
        ${m.claude ? `<section class="cv-reponse-claude"><p class="cv-claude-tete">${ICONE_CLAUDE}<b>Réponse de Claude</b></p>${mdSimple(m.claude)}<p class="aide">Générée par IA à partir des clauses du contrat : vérifiez toujours la clause citée.</p></section>` : ""}
        ${m.claudeErreur ? `<p class="cv-claude-err">${esc(m.claudeErreur)}${m.claudeLien ? ` <a href="${esc(lienClaude(promptClaude(m.question, ex, true)))}" target="_blank" rel="noopener">Ouvrir dans Claude ↗</a>` : ""}</p>` : ""}
        ${ex.map((e) => `<details class="cv-ex"><summary><span class="cv-num">${esc(nomClause(e))}</span><small>${esc(e.titre || "")}</small></summary><p>${esc(e.texte)}</p>${lienPdfConvention(e.page) ? `<a href="${lienPdfConvention(e.page)}" target="_blank" rel="noopener">Ouvrir le PDF à cette page ↗</a>` : ""}</details>`).join("")}</details>`
        : `<p>Aucune clause trouvée avec ces mots. Essayez avec d'autres mots, par exemple « vacances », « temps supplémentaire » ou « prime de nuit ».</p>`}
      </article>`;
    }).join("") + (cv.enCours ? `<article class="panneau cv-r cv-attente"><span class="cv-points"><i></i><i></i><i></i></span> Recherche dans le contrat…</article>` : "");
    $("#cv-suggestions").hidden = cv.fil.length > 0 || !$("#cv-avis").hidden;
    $("#cv-effacer").hidden = !cv.fil.length;
    $$("[data-cv-apple]", el).forEach((b) => b.addEventListener("click", () => expliquerAppleIA(Number(b.dataset.cvApple))));
    if (cv.appleIA === null) { cv.appleIA = false; verifierAppleIA(); }
    $$("[data-cv-lire]", el).forEach((b) => b.addEventListener("click", () => lire(Number(b.dataset.cvLire))));
    $$("[data-cv-copier]", el).forEach((b) => b.addEventListener("click", async () => {
      const m = cv.fil[Number(b.dataset.cvCopier)];
      try { await navigator.clipboard.writeText(promptClaude(m.question, m.extraits || [], false)); toast("Copié. Collez-le dans Claude."); }
      catch { toast("Copie impossible sur cet appareil. Utilisez « Demander à Claude »."); return; }
      setTimeout(() => window.open("https://claude.ai/new", "_blank", "noopener"), 700);
    }));
    majBoutonsLecture();
    const dernier = el.lastElementChild;
    if (dernier) dernier.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function initConvention() {
    if (!accesConvention()) { afficherVue("accueil"); return; }
    const c = etat.convention, sq = conventionSQ();
    $("#cv-ref").textContent = c ? [c.titre, c.periode, c.corps].filter(Boolean).join(" · ") : "Contrat de travail APPQ · 2022-2028 · Sûreté du Québec";
    $$(".cv-sq").forEach((el) => (el.hidden = !sq));
    $$(".cv-autre").forEach((el) => (el.hidden = sq));
    if (sq) rendreEchelle();
    let accepte = false;
    try { accepte = localStorage.getItem("pm-convention-voix") === "1"; } catch { /* facultatif */ }
    $("#cv-avis").hidden = accepte;
    $("#cv-form").hidden = !accepte;
    rendreConvention();
  }
  $("#cv-avis-ok").addEventListener("click", () => {
    try { localStorage.setItem("pm-convention-voix", "1"); } catch { /* facultatif */ }
    initConvention();
    $("#cv-texte").focus();
  });
  // iOS exige un toucher avant la première lecture : on « réveille » la voix pendant le toucher
  function reveillerVoix() { if (voixPossible() && !cv.voixPrete) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); cv.voixPrete = true; } }
  async function poserQuestionConvention(question, vocal = false) {
    question = question.trim();
    if (!question || cv.enCours) return;
    if ($("#cv-form").hidden) { $("#cv-avis").scrollIntoView({ behavior: "smooth" }); return toast("Lisez l'avis, puis touchez « J'ai compris »."); }
    arreterLecture();
    cv.fil.push({ role: "user", question });
    cv.enCours = true; $("#cv-envoyer").disabled = true;
    rendreConvention();
    // Question de suivi courte : la recherche garde le sujet de la question précédente
    const prec = [...cv.fil].reverse().find((x) => x.role === "resultat" && !x.erreur);
    const suivi = prec && (motsIA(question).length <= 2 || /^\s*(et|pis|puis|pour)\b/.test(normIA(question)));
    const { data, error } = await sb.rpc("convention_recherche", { p_q: suivi ? prec.question + " " + question : question, p_n: 10 });
    cv.enCours = false; $("#cv-envoyer").disabled = false;
    const extraits = data || [];
    cv.fil.push(error ? { role: "resultat", question, erreur: traduireErreur(error) } : { role: "resultat", question, extraits, ia: repondreIA(question, extraits, suivi ? prec.question : null) });
    sauverFilCv();
    rendreConvention();
    // Question posée à voix haute : la réponse est lue tout de suite
    if (vocal && !error && voixPossible()) lire(cv.fil.length - 1);
  }
  $("#cv-form").addEventListener("submit", (e) => {
    e.preventDefault();
    reveillerVoix();
    const t = $("#cv-texte").value;
    $("#cv-texte").value = ""; $("#cv-texte").style.height = "auto";
    poserQuestionConvention(t, cv.vocal);
    cv.vocal = false;
  });
  $("#cv-texte").addEventListener("input", (e) => { const z = e.target; z.style.height = "auto"; z.style.height = Math.min(z.scrollHeight, 140) + "px"; });
  $("#cv-texte").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); $("#cv-form").requestSubmit(); }
  });
  $$("[data-cv-q]").forEach((b) => b.addEventListener("click", () => { reveillerVoix(); poserQuestionConvention(b.dataset.cvQ); }));
  $("#cv-effacer").addEventListener("click", () => { arreterLecture(); cv.fil = []; sauverFilCv(); rendreConvention(); });
  // Micro : dictée du navigateur si elle existe; sinon, le micro du clavier de l'iPhone fait le travail
  $("#cv-micro").addEventListener("click", () => {
    reveillerVoix();
    arreterLecture();
    if (!Reconnaissance) {
      $("#cv-texte").focus();
      cv.vocal = true;
      return toast("Touchez le micro 🎤 du clavier pour dicter votre question, puis Envoyer : la réponse sera lue à voix haute.");
    }
    if (cv.ecoute) { cv.ecoute.stop(); return; }
    const r = new Reconnaissance();
    r.lang = "fr-CA"; r.interimResults = true; r.maxAlternatives = 1;
    let final = "";
    r.onresult = (ev) => {
      let t = "";
      for (const res of ev.results) t += res[0].transcript;
      $("#cv-texte").value = t;
      if (ev.results[ev.results.length - 1].isFinal) final = t;
    };
    r.onerror = (ev) => { if (ev.error === "not-allowed") toast("Autorisez le micro pour ce site dans les réglages du navigateur."); };
    r.onend = () => {
      cv.ecoute = null; $("#cv-micro").classList.remove("ecoute");
      const t = (final || $("#cv-texte").value).trim();
      if (t) { $("#cv-texte").value = ""; poserQuestionConvention(t, true); }
    };
    cv.ecoute = r; $("#cv-micro").classList.add("ecoute");
    try { r.start(); } catch { cv.ecoute = null; $("#cv-micro").classList.remove("ecoute"); }
  });
  if (voixPossible()) speechSynthesis.getVoices(); // charge la liste des voix
  document.addEventListener("visibilitychange", () => { if (document.hidden) arreterLecture(); });

  /* ---------------- Glisser vers le bas pour fermer une feuille (téléphone) ----------------
     Toutes les fenêtres qui montent du bas (.fiche-compte) : on les tire vers le bas avec le doigt.
     Si on descend assez (ou d'un coup rapide), la fenêtre se ferme par son bouton ✕ (mêmes effets qu'un clic). */
  (() => {
    let g = null;
    const fermerFeuille = (f) => {
      const b = f.querySelector(":scope > .fermer, :scope > [aria-label='Fermer'], .fermer, [aria-label='Fermer']");
      if (b) b.click();
    };
    document.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1 || matchMedia("(min-width: 700px)").matches) return;
      const f = e.target.closest(".voile:not([hidden]) .fiche-compte");
      if (!f || e.target.closest("input, textarea, select, [contenteditable], .leaflet-container, .no-glisser")) return;
      // Fenêtres obligatoires (consentement, vérification) : pas de ✕, donc pas de glisser
      if (!f.querySelector(".fermer, [aria-label='Fermer']")) return;
      // Seulement quand le contenu est en haut (sinon le doigt fait défiler la fenêtre normalement)
      let el = e.target, defile = false;
      while (el && el !== f.parentElement) { if (el.scrollTop > 0) { defile = true; break; } el = el.parentElement; }
      if (defile) return;
      g = { f, y0: e.touches[0].clientY, t0: Date.now(), dy: 0, actif: false };
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (!g) return;
      const dy = e.touches[0].clientY - g.y0;
      if (!g.actif) { if (dy > 8) { g.actif = true; g.f.style.transition = "none"; } else if (dy < -4) { g = null; return; } else return; }
      g.dy = Math.max(0, dy);
      g.f.style.transform = `translateY(${g.dy}px)`;
      const v = g.f.closest(".voile"); if (v) v.style.opacity = String(Math.max(.35, 1 - g.dy / 600));
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    const finir = () => {
      if (!g) return;
      const { f, dy, t0, actif } = g; g = null;
      if (!actif) return;
      const v = f.closest(".voile");
      const vite = dy / Math.max(1, Date.now() - t0) > 0.6;
      if (dy > 110 || (vite && dy > 40)) {
        f.style.transition = "transform .2s ease-in"; f.style.transform = "translateY(100%)";
        setTimeout(() => { fermerFeuille(f); f.style.transition = ""; f.style.transform = ""; if (v) v.style.opacity = ""; }, 190);
      } else {
        f.style.transition = "transform .25s cubic-bezier(.2,.8,.2,1)"; f.style.transform = "";
        if (v) v.style.opacity = "";
        setTimeout(() => { f.style.transition = ""; }, 260);
      }
    };
    document.addEventListener("touchend", finir, { passive: true });
    document.addEventListener("touchcancel", finir, { passive: true });
  })();

  /* ---------------- Navigation ---------------- */
  function afficherVue(nom) {
    if (nom === "messages") nom = FEUILLE_OFFERTE ? "feuille" : "forum"; // messagerie retirée le 13 novembre 2026
    if (nom === "feuille" && !FEUILLE_OFFERTE) nom = "fonctions"; // feuille de poste retirée pour le moment
    if (nom === "paie") { ouvrirPaie(); return; }
    if (nom === "horaire" && !etat.versPaie && hr.onglet === "stats" && stats.contexte === "paie" && etat.vue !== "horaire") { hr.onglet = "calendrier"; stats.contexte = "horaire"; }
    if (nom !== "compte" && nom !== etat.vue) etat.vueAvant = nom;
    etat.vue = nom;
    document.body.dataset.vue = nom;
    document.body.classList.toggle("nav2", nav2());
    if (nom !== "carte") document.body.classList.remove("carte-plein");
    majOngletCourant();
    const verrou = VUES_VERROU.includes(nom) && !courrielVerifie();
    $$(".vue").forEach((v) => (v.hidden = v.id !== (verrou ? "vue-verrou" : "vue-" + nom)));
    history.replaceState(null, "", "#" + nom);
    if (verrou) { afficherVerrou(nom); return; }
    if (nom !== "admin") compterSection(nom === "horaire" && hr.onglet === "stats" && stats.contexte === "paie" ? "paie" : nom);
    if (nom === "csr") initCsr();
    if (nom === "constats") initConstats();
    if (nom === "statscsr") initStatsCsr();
    if (nom === "carte") {
      // Leaflet est chargé seulement quand la carte sert (premier affichage plus rapide)
      if (!etat.carte && !etat.placer) etat.placer = (...args) => { etat.placerAttente = args; };
      chargerLeaflet().then(() => {
        initCarte(); personnaliserCarte();
        if (etat.placerAttente) { const a = etat.placerAttente; etat.placerAttente = null; setTimeout(() => etat.placer(...a), 150); }
        const pt = pointPartageEnAttente();
        if (pt) { try { sessionStorage.removeItem("pm-point"); } catch { /* facultatif */ } setTimeout(() => etat.placer(pt[0], pt[1], "Point partagé", 16), 300); }
      }).catch(() => toast("La carte n'a pas pu se charger. Vérifiez votre connexion, puis réessayez."));
    }
    if (nom === "corps") initCorps();
    if (nom === "admin") { initAdmin(); majCapacite(); }
    if (nom === "compte") { initCompte(); majBlocsNotif(); majMfaCompte(); }
    if (nom === "horaire") initHoraire();
    if (nom === "accueil") initAccueil();
    if (nom === "meteo") initMeteo();
    if (nom === "apropos") rendreAPropos();
    if (nom === "comparatif") rendreComparatif();
    if (nom === "groupes") initGroupes();
    if (nom === "fonctions") rendreFonctions();
    if (nom === "entreprises") rendreEntreprises();
    visiteDeVue(nom);
    if (nom === "reglages") { rendreVisitesReglages(); majBlocsNotif(); majChoixTheme(); rendreStyles(); majReglagePartage(); majReglagesHoraire(); majConsentementReglages(); }
    if (nom === "messages") { initMessages(); majBlocsNotif(); }
    if (nom === "forum") initForum();
    if (nom === "idees") initIdees();
    if (nom === "convention") initConvention();
    if (nom === "feuille") initFeuille();
    informerNatif();
  }
  // Phrase lue par Siri dans l'app iOS (« Prochain quart ») : calculée ici, gardée par l'app
  function phraseProchainQuart() {
    try {
      if (!hr.config || !hr.chargé) return null;
      const n0 = jourUTC(aujourdhuiISO());
      for (let i = 0; i < 45; i++) {
        const iso = isoDe(n0 + i), q = quartDu(iso, hr);
        if (!q.code || !["J", "S", "N", "X", "F", "T"].includes(q.code)) continue;
        const h = heuresJour(q.code, iso, hr);
        const quand = i === 0 ? "aujourd'hui" : i === 1 ? "demain" : new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
        const heures = h ? `, de ${h[0].replace(":", " h ").replace(" h 00", " h")} à ${h[1].replace(":", " h ").replace(" h 00", " h")}` : "";
        return `Votre prochain quart : ${QUARTS[q.code] ? QUARTS[q.code].nom.toLowerCase() : q.code}, ${quand}${heures}.`;
      }
      return "Aucun quart prévu dans les 45 prochains jours.";
    } catch { return null; }
  }
  // Pont avec l'app iOS : le site informe l'app (onglet, badges, fenêtres ouvertes) et l'app pilote la navigation
  let natifPrevu = false;
  function informerNatif() {
    if (!pontNatif || natifPrevu) return;
    natifPrevu = true;
    requestAnimationFrame(() => {
      natifPrevu = false;
      const nb = (id) => { const b = document.getElementById(id); return b && !b.hidden ? parseInt(b.textContent, 10) || 1 : 0; };
      try {
        pontNatif.postMessage({
          vue: etat.vue || "accueil",
          onglet: (() => { try { return ongletCourant(); } catch { return etat.vue || "accueil"; } })(),
          titre: (() => { try { const o = ongletCourant(); return o === "paie" ? (etat.vue === "convention" ? "Contrat de travail" : "Ma paie") : o === "fonctions" ? (etat.vue === "fonctions" ? "Fonctionnalités" : etat.vue === "groupes" ? "Calendriers de groupe" : etat.vue === "idees" ? "Idées" : etat.vue === "forum" ? "Forum" : etat.vue === "feuille" ? "Feuille de poste" : null) : null; } catch { return null; } })(),
          connecte: !$("#ecran-app").hidden,
          modal: !!document.querySelector(".voile:not([hidden]), .avert:not([hidden])"),
          plein: document.body.classList.contains("carte-plein"),
          admin: !!(etat.profil && etat.profil.role === "admin"),
          messages: nb("badge-messages"),
          attente: nb("badge-nav-admin"),
          prochain: phraseProchainQuart(),
          // barre native : l'app suit la barre du site (nouvelle barre à l'essai pour l'administrateur)
          onglets: nav2() ? [["accueil", "Accueil", "house", "house.fill"], ["horaire", "Horaire", "calendar", "calendar"], ["carte", "Carte", "map", "map.fill"], ["csr", "Lois", "book.closed", "book.closed.fill"], ["fonctions", "Plus", "ellipsis.circle", "ellipsis.circle.fill"]].map(([id, t, i, ip]) => ({ id, t, i, ip })) : null,
        });
      } catch { /* l'app n'écoute pas */ }
    });
  }
  if (pontNatif) {
    new MutationObserver(informerNatif).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class"] });
    window.pmNatif = {
      aller: (v) => { if ($("#ecran-app").hidden) return; fermerMenu(); const b = $(`.nav [data-vue='${v}']`); if (b) b.click(); else afficherVue(v); },
      menu: () => { if (!$("#ecran-app").hidden) ouvrirMenu(); },
      actualiser: () => location.reload(),
    };
    informerNatif();
  }
  // Menu de la photo de profil
  function ouvrirMenu() {
    const p = etat.profil;
    $("#menu-nom").textContent = p.nom_complet || p.email;
    $("#menu-sous").textContent = [p.grade, p.corps_police].filter(Boolean).join(" · ") || p.email;
    remplirAvatar($("#menu-avatar"), p);
    $("#menu-voile").hidden = false;
    $("#btn-menu").setAttribute("aria-expanded", "true");
  }
  function fermerMenu() { $("#menu-voile").hidden = true; $("#btn-menu").setAttribute("aria-expanded", "false"); }
  $("#btn-menu").addEventListener("click", ouvrirMenu);
  // Rafraîchir : va chercher la dernière version de l'app et des données, puis recharge
  const rafraichirApp = async (e) => {
    const b = e.currentTarget;
    if (b.classList.contains("tourne")) return;
    b.classList.add("tourne");
    try { localStorage.removeItem("pm-carte-apple-ko"); } catch { /* facultatif */ }
    try {
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update().catch(() => {});
      }
    } catch { /* sans gravité */ }
    const vue = etat.vue;
    setTimeout(() => { location.hash = vue; location.reload(); }, 350);
  };
  $("#btn-rafraichir").addEventListener("click", rafraichirApp);
  $("#btn-rafraichir-haut").addEventListener("click", rafraichirApp);
  // Carte : panneau Couches fermé par défaut (la carte prend toute la place), ouvert d'un toucher
  $("#legende-bascule").addEventListener("click", (e) => {
    const ouvert = e.currentTarget.getAttribute("aria-expanded") === "true";
    e.currentTarget.setAttribute("aria-expanded", String(!ouvert));
    $("#legende-corps").hidden = ouvert;
    $("#legende").classList.toggle("ouverte", !ouvert);
  });
  $("#btn-reglages").addEventListener("click", () => afficherVue("reglages"));
  $("#menu-voile").addEventListener("click", (e) => { if (e.target.id === "menu-voile") fermerMenu(); });
  $$("[data-menu]").forEach((b) => b.addEventListener("click", () => { fermerMenu(); afficherVue(b.dataset.menu); }));
  // Mode nuit rouge : bascule rapide depuis le menu (revient ensuite au style précédent)
  function majBoutonNuit() { const b = $("#menu-nuit"); if (b) $("span", b).textContent = styleChoisi === "nuit" ? "Quitter le mode nuit rouge" : "Mode nuit rouge"; }
  function basculerNuitRouge(depuisMenu) {
    styleChoisi = styleChoisi === "nuit" ? "moderne" : "nuit";
    try { localStorage.setItem("pm-style", styleChoisi); } catch { /* facultatif */ }
    appliquerStyle(styleChoisi); majBoutonNuit(); rendreStyles();
    if (depuisMenu) fermerMenu();
    toast(styleChoisi === "nuit" ? "Mode nuit rouge activé" : "Mode nuit rouge désactivé");
  }
  if ($("#menu-nuit")) $("#menu-nuit").addEventListener("click", () => basculerNuitRouge(true));
  majBoutonNuit();
  { const v = (document.querySelector('script[src^="app.js"]') || {}).src || ""; const m = v.match(/v=(\d{8})(\d{4})/); if (m) $("#rg-version").textContent = `Version du ${m[1].slice(6, 8)}/${m[1].slice(4, 6)}/${m[1].slice(0, 4)}`; }
  $$(".nav button").forEach((b) => b.addEventListener("click", () => {
    const v = b.dataset.vue;
    if (v === "horaire") { // l'onglet Horaire ramène toujours au calendrier de l'usager
      if (nav2() || hr.onglet === "poste" || hr.onglet === "ts" || hr.onglet === "beta" || (hr.onglet === "stats" && stats.contexte === "paie")) hr.onglet = "calendrier";
      stats.contexte = "horaire";
    }
    afficherVue(v);
    if (v === "horaire") rendreHoraire();
    if (v === "csr" && nav2() && $("[data-csr-onglet='vitesse'][aria-selected='true']")) { ongletLois("articles"); majOngletCourant(); }
  }));
  $("#btn-admin-haut").addEventListener("click", () => afficherVue("admin"));
  /* Cinq onglets, un par besoin : Accueil · Horaire · Paie · Terrain · Poste.
     Chaque section n'a qu'une seule place; les sous-onglets (Paie, Terrain, Poste) font le lien entre les vues existantes. */
  const contexteStats = () => { try { return stats.contexte; } catch { return "horaire"; } };
  // App iPhone d'avant le build 3020 (2026.11.10) : barre native Accueil · Lois · Carte · Horaire · Poste
  const appIOSAncienne = (() => { const m = navigator.userAgent.match(/PoliceManagementApp\/(\d{4})\.(\d{2})\.(\d{2})/); return !!m && +(m[1] + m[2] + m[3]) < 20261110; })();
  // Nouvelle barre (administrateur seulement, à l'essai) : Accueil · Horaire · Carte · Lois · ⋯ (Fonctionnalités).
  // Horaire = mon calendrier seulement; Paie, Heures, Poste, TS, partage, Vitesses, Météo… passent dans ⋯.
  const nav2 = () => !!(etat.profil && etat.profil.role === "admin");
  function ongletCourant() {
    const v = etat.vue;
    if (nav2()) {
      if (v === "carte") return "carte";
      if (v === "csr") return $("[data-csr-onglet='vitesse'][aria-selected='true']") ? "fonctions" : "csr";
      if (v === "horaire") return hr.onglet === "calendrier" && contexteStats() !== "paie" ? "horaire" : "fonctions";
      if (v === "accueil") return "accueil";
      return "fonctions";
    }
    if (appIOSAncienne && ["carte", "corps", "meteo"].includes(v)) return "carte";
    if ((v === "horaire" && hr.onglet === "stats" && contexteStats() === "paie") || v === "convention") return "paie";
    if (["forum", "feuille", "messages", "idees", "entreprises", "soutien", "reglages", "compte", "apropos", "comparatif", "constats", "statscsr", "groupes"].includes(v)) return "fonctions"; // l'onglet Poste est remplacé par Fonctionnalités
    if (v === "horaire" && (hr.onglet === "poste" || hr.onglet === "ts")) return "horaire";
    if (["csr", "carte", "corps", "meteo"].includes(v)) return "csr";
    return v;
  }
  function majOngletCourant() {
    const o = ongletCourant();
    $$(".nav button").forEach((b) => (b.dataset.vue === o ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
    $("#btn-admin-haut").classList.toggle("actif", etat.vue === "admin");
    const v = etat.vue;
    const sous = ["forum", "feuille", "messages", "idees"].includes(v) ? v : v === "horaire" ? hr.onglet : "";
    $$("[data-poste]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.poste === sous)));
    const vit = !!$("[data-csr-onglet='vitesse'][aria-selected='true']");
    const terr = v === "csr" ? (vit ? "vitesse" : "lois") : v === "meteo" ? "meteo" : "carte";
    $$("[data-terrain]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.terrain === terr)));
    // Sous-onglet actif toujours visible dans la bande défilante
    requestAnimationFrame(() => $$(".sous-nav").forEach((n) => { const b = $("[aria-checked='true']", n); if (b && n.offsetParent) n.scrollLeft = Math.max(0, b.offsetLeft - (n.clientWidth - b.offsetWidth) / 2); }));
    informerNatif();
  }
  // Terrain : Lois, Vitesses, Carte (avec « Qui couvre ? » et « Où suis-je ? ») et Météo et 511
  $$("[data-terrain]").forEach((b) => b.addEventListener("click", () => {
    const t = b.dataset.terrain;
    if (t === "lois" || t === "vitesse") {
      afficherVue("csr");
      if (t === "vitesse") ongletLois("vitesse");
      else if ($("[data-csr-onglet='vitesse'][aria-selected='true']")) ongletLois("articles");
    } else afficherVue(t);
    majOngletCourant();
    const vue = $("#vue-" + etat.vue); if (vue) vue.scrollTop = 0;
  }));
  // Paie : Paie · Banques · Temps supp. · Dépenses · Retraite (SQ) et Contrat de travail
  const MODES_PAIE = ["paie", "banques", "ts", "depenses", "retraite"];
  function ouvrirPaie(mode) {
    stats.contexte = "paie";
    $("#vue-horaire").classList.add("ctx-paie");
    if (hr.vue || hr.cible === "conjoint") { hr.vue = null; hr.cible = "moi"; const q = $("#hr-qui"); if (q) q.value = ""; }
    if (mode && MODES_PAIE.includes(mode)) stats.mode = mode;
    else if (!MODES_PAIE.includes(stats.mode)) stats.mode = estSQ() ? "paie" : "ts";
    stats.dejaOuvert = true;
    hr.onglet = "stats";
    etat.versPaie = true;
    try { afficherVue("horaire"); } finally { etat.versPaie = false; }
    history.replaceState(null, "", "#paie");
    ouvrirOngletStats();
    $("#vue-horaire").scrollTop = 0;
  }
  $$("[data-paie]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.paie !== "contrat") ouvrirPaie(b.dataset.paie); }));
  $$("[data-stats-contrat]").forEach((b) => b.addEventListener("click", () => { afficherVue("convention"); $("#vue-convention").scrollTop = 0; }));
  // Mon poste : feuille de poste, horaire du poste, TS du poste, forum, messages et idées
  if (!FEUILLE_OFFERTE) $$("[data-poste='feuille']").forEach((b) => b.remove());
  $$("[data-poste]").forEach((b) => b.addEventListener("click", () => {
    const p = b.dataset.poste;
    if (["feuille", "forum", "messages", "idees"].includes(p)) { afficherVue(p); return; }
    hr.onglet = p;
    afficherVue("horaire");
    compterSection(p === "ts" ? "ts-poste" : "horaire-poste");
    rendreHoraire(); chargerPoste(true);
    $("#vue-horaire").scrollTop = 0;
  }));

  /* ---------------- Horaire rotatif ---------------- */
  const QUARTS = {
    J: { nom: "Jour" }, S: { nom: "Soir" }, N: { nom: "Nuit" }, C: { nom: "Congé" },
    V: { nom: "Vacances" }, M: { nom: "Maladie" }, F: { nom: "Formation" }, T: { nom: "Cour" }, X: { nom: "Temps supp." },
    O: { nom: "Obligation familiale" }, H: { nom: "Férié" }, L: { nom: "Maladie longue durée" }, B: { nom: "Banque de temps" },
    E: { nom: "Événement familial" }, P: { nom: "Congé parental" }, D: { nom: "Congé D repris" }, A: { nom: "Accident de travail" },
    Y: { nom: "Libération syndicale" }, U: { nom: "Sans traitement" },
  };
  // Motifs des congés selon le contrat de travail APPQ (art. 25, 26, 27, 33, 36) : [clé, libellé, jours, payé]
  const MOTIFS = {
    E: [
      ["mariage", "Mon mariage ou union civile", "7 jours consécutifs, payés (25.01 a)"],
      ["mariage-famille", "Mariage de mon père, ma mère, mon enfant, mon frère ou ma sœur", "Le jour du mariage, payé, si j'y assiste (25.01 b)"],
      ["deces-conjoint", "Décès de mon conjoint ou de mon enfant", "7 jours consécutifs, payés (25.01 c)"],
      ["deces-parent", "Décès de mon père, ma mère, mon frère ou ma sœur", "3 jours payés, plus 2 jours sans traitement au besoin (25.01 d)"],
      ["deces-beaux", "Décès de mon beau-père ou de ma belle-mère", "3 jours consécutifs, payés (25.01 e)"],
      ["deces-domicile", "Décès d'un beau-frère, belle-sœur, gendre, bru ou grand-parent qui habitait chez moi", "3 jours consécutifs, payés (25.01 f)"],
      ["deces-autre", "Décès d'un beau-frère, belle-sœur, gendre, bru ou grand-parent", "Le jour des funérailles ou du décès, payé (25.01 g)"],
      ["deces-enfant-conjoint", "Décès de l'enfant de mon conjoint", "5 jours, dont 2 payés (25.03)"],
      ["distance", "Jour additionnel : événement à plus de 240 km", "1 jour payé (25.04)"],
      ["demenagement", "Mon déménagement", "2 jours payés, au plus 2 jours par année civile (25.05)"],
      ["serieux", "Présence requise auprès de ma famille immédiate (raisons sérieuses)", "Payé, sur demande écrite motivée (25.07)"],
    ],
    P: [
      ["naissance", "Naissance de mon enfant", "5 jours ouvrables payés, entre l'accouchement et le 15ᵉ jour après le retour à la maison (33.32)"],
      ["maternite", "Congé de maternité", "21 semaines; indemnité de 93 % du traitement moins le RQAP (33.09, 33.19)"],
      ["paternite", "Congé de paternité", "5 semaines; traitement complété au-delà du RQAP (33.33, 33.34)"],
      ["adoption-jours", "Adoption : congé de 5 jours", "5 jours ouvrables payés (33.37)"],
      ["adoption", "Congé pour adoption", "5 semaines (33.38)"],
      ["adoption-prep", "En vue d'une adoption", "Jusqu'à 10 semaines sans traitement (33.43)"],
      ["parental", "Congé parental sans traitement", "Jusqu'à 104 semaines après la maternité, la paternité ou l'adoption (33.44)"],
      ["grossesse", "Congé spécial : complication de grossesse", "Durée prescrite par certificat médical (33.30)"],
      ["retrait", "Retrait préventif (grossesse ou allaitement)", "Affectation ou congé spécial (33.29)"],
      ["enfant-malade", "Enfant mineur malade ou handicapé ayant besoin de moi", "Jusqu'à 1 an sans traitement (33.47)"],
    ],
    U: [
      ["general", "Congé sans traitement", "Jusqu'à 12 mois, sur demande écrite (26.01)"],
      ["dix-ans", "Congé sans traitement : 10 ans de service", "Jusqu'à 12 mois, demande 30 jours avant, une fois par 10 ans (26.02)"],
      ["evenement", "Événement familial sans traitement", "Décès d'un petit-enfant, mariage de l'enfant du conjoint, jours additionnels (25.01 d, 25.02, 25.03)"],
      ["obligation", "Obligation familiale non payée", "Au-delà des 2 premières journées payées (25.08)"],
      ["differe", "Congé à traitement différé", "Selon l'entente (art. 27)"],
      ["ecole", "Libération : École nationale de police", "Sans traitement (art. 36)"],
    ],
  };
  const NON_PAYES_P = ["adoption-prep", "parental", "enfant-malade"];
  // Congés de plusieurs jours consécutifs (les jours de congé hebdomadaire sont inclus, 25.06) : [jours, jours payés]
  const DUREES_MOTIF = {
    "E:mariage": [7, 7], "E:deces-conjoint": [7, 7], "E:deces-parent": [3, 3], "E:deces-beaux": [3, 3], "E:deces-domicile": [3, 3],
    "E:deces-enfant-conjoint": [5, 2], "E:demenagement": [2, 2], "P:maternite": [147, 147], "P:paternite": [35, 35], "P:adoption": [35, 35],
  };
  const RQAP_P = ["maternite", "paternite", "adoption", "grossesse", "retrait"];
  const QUARTS_CYCLE = ["J", "S", "N", "C"];
  const HEURES_DEFAUT = { J: ["07:00", "19:00"], S: ["15:00", "23:00"], N: ["19:00", "07:00"] };
  const MODELES = {
    "4-4J": "JJJJCCCC", "4-4JN": "JJJJCCCCNNNNCCCC", "223": "JJCCJJJCCJJCCCNNCCNNNCCNNCCC",
    "7-7": "JJJJJJJCCCCCCC", "3-3": "JJJCCC", "5-2": "JJJJJCC", "JSN": "JJJJJCCSSSSSCCNNNNNCC",
    // Rotations 12 h courantes
    "dupont": "NNNNCCCJJJCNNNCCCJJJJCCCCCCC", "3-3JN": "JJJCCCNNNCCC", "4-3-3-4": "JJJJCCCJJJCCCC",
    "4-3-3-4JN": "JJJJCCCJJJCCCCNNNNCCCNNNCCCC", "2-3-2": "JJCCCJJCCJJJCC", "5-5-4-4": "JJJJJCCCCCNNNNCCCC",
    "223J": "JJCCJJJCCJJCCC",
    // Rotations 8 h
    "swing": "JJJJJJJCCSSSSSSSCCNNNNNNNCCC", "6-2": "JJJJJJCCSSSSSSCCNNNNNNCC", "6-3": "JJJJJJCCC",
    "4-2": "JJJJCCSSSSCCNNNNCC", "JSN5-2": "JJJJJCCSSSSSCCNNNNNCC",
    // Autres
    "4-3": "JJJJCCC", "5-4-9": "JJJJJCCJJJJCCC", "4-4S": "SSSSCCCC", "4-4N": "NNNNCCCC",
    // Sûreté du Québec : horaire hybride H1 (annexe J), cycle de 35 jours, 3 fins de semaine de congé sur 5
    "SQ-H1": "JJJJCCCSSCCJJJCCSSSCCNNNNNNNCCCCCCC",
    // Gabarits conformes aux règles du contrat (10.15, annexe I) : l'ordre exact des jours est à l'annexe J et à l'horaire affiché
    "SQ-H2": "CCJJJCCCCJJJCCCCJJJCCCCJJJCCCJJJJCC",
    "SQ-H3-9": "CJJJJCCCSSSSCCCNNNNCCCJJJJCCSSSSSCC",
    "SQ-H3-12": "CCCCJJCCCNNNCCCJJJCCCNNCCCJJJCCCNNN",
    "SQ-I12": "CCJJJCCCCNNNCCCJJJJCCCNNNNCC",
    "SQ-13-15-28": "CJJJCCCCNNNCCCCJJJCCCNNNNCCC",
    "SQ-16-19-35": "CCJJJCCCCNNNCCCCJJJCCCCNNNCCCJJJJCC",
    "SQ-ALMA": "JJJCCJJCCCNNNCCNNCCC",
    "SQ-4-3": "JJJJCCC",
  };
  // Référence : l'équipe 2 commence le cycle le lundi 5 octobre 2026; chaque équipe suivante une semaine plus tard
  const H12_SQ = { J: ["07:00", "19:00"], S: ["16:00", "04:00"], N: ["19:00", "07:00"] };
  const H9_SQ = { J: ["07:00", "16:00"], S: ["15:00", "00:00"], N: ["23:00", "08:00"] };
  const MODELES_SQ = {
    "SQ-H1": { debut: "2026-10-05", equipeRef: 2, hybride: true },
    "SQ-H2": { heures: H12_SQ, gabarit: true }, "SQ-H3-9": { heures: H9_SQ, gabarit: true }, "SQ-H3-12": { heures: H12_SQ, gabarit: true },
    "SQ-I12": { heures: H12_SQ, gabarit: true }, "SQ-13-15-28": { heures: H12_SQ, gabarit: true }, "SQ-16-19-35": { heures: H12_SQ, gabarit: true },
    "SQ-ALMA": { heures: H12_SQ, gabarit: true }, "SQ-4-3": { heures: H9_SQ, gabarit: true },
  };
  document.getElementById("hr-equipe").addEventListener("change", () => {
    const m = document.getElementById("hr-modele").value;
    if (!MODELES_SQ[m]) return;
    const deb = debutEquipeSQ(m, document.getElementById("hr-equipe").value);
    hr.brouillon.debut = deb; document.getElementById("hr-debut").value = deb; rendreBrouillon();
  });
  function debutEquipeSQ(modele, equipe) {
    const sq = MODELES_SQ[modele], L = MODELES[modele].length;
    const ref = jourUTC(sq.debut) + ((+equipe || sq.equipeRef) - sq.equipeRef) * 7;
    const n = Math.floor((jourUTC(aujourdhuiISO()) - ref) / L);
    return isoDe(ref + n * L);
  }
  const H8 = { J: ["07:00", "15:00"], S: ["15:00", "23:00"], N: ["23:00", "07:00"] };
  const H12 = { J: ["07:00", "19:00"], S: ["11:00", "23:00"], N: ["19:00", "07:00"] };
  const MODELES_HEURES = { dupont: H12, "3-3JN": H12, "4-3-3-4": H12, "4-3-3-4JN": H12, "2-3-2": H12, "5-5-4-4": H12, "223J": H12, "223": H12, "4-4JN": H12, "7-7": H12,
    swing: H8, "6-2": H8, "6-3": H8, "4-2": H8, "JSN5-2": H8, "JSN": H8, "4-3": { ...H8, J: ["07:00", "16:00"] }, "5-4-9": { ...H8, J: ["07:00", "16:00"] } };
  const MS_JOUR = 86400000;
  const jourUTC = (iso) => { const [a, m, j] = iso.split("-").map(Number); return Date.UTC(a, m - 1, j) / MS_JOUR; };
  const isoDe = (n) => new Date(n * MS_JOUR).toISOString().slice(0, 10);
  const aujourdhuiISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  // hr.config / hr.exceptions = mon horaire ; hr.vue = horaire d'un collègue affiché en lecture seule
  const hr = { config: null, exceptions: {}, mois: null, brouillon: null, jourChoisi: null, vue: null, partages: [], conj: null, cible: "moi" };
  // hr.conj = 2e calendrier (conjoint·e), privé ; hr.cible = calendrier en cours d'édition
  const cibleEdition = () => (hr.cible === "conjoint" && hr.conj ? hr.conj : hr);
  const affichee = () => hr.vue || cibleEdition();

  function quartDu(iso, src = affichee()) {
    const e = (src.exceptions || {})[iso];
    const c = src.config;
    let prevu = null;
    if (c && c.cycle && c.cycle.length && c.debut) {
      const n = jourUTC(iso) - jourUTC(c.debut);
      prevu = c.cycle[((n % c.cycle.length) + c.cycle.length) % c.cycle.length];
    }
    const mo = e && e.motif && MOTIFS[e.type] ? MOTIFS[e.type].find(([k]) => k === e.motif) : null;
    const tsps = e ? [e.tspAvant && e.tspAvant.debut ? { ...e.tspAvant, moment: "avant" } : null, e.tsp && e.tsp.debut ? { ...e.tsp, moment: "apres" } : null].filter(Boolean) : [];
    const plus = e && Array.isArray(e.plus) ? e.plus.filter((k) => QUARTS[k]) : [];
    const pi = e && e.plusInfo && e.plusInfo.X;
    if (plus.includes("X") && pi && pi.debut && pi.fin && e.type !== "X") tsps.push({ ...pi, moment: "plus" });
    const seulementPlus = !!e && e.type === prevu && Object.keys(e).every((k) => ["type", "plus", "plusInfo", "note"].includes(k)) && !e.note;
    return { code: e ? e.type : prevu, prevu, note: e ? e.note : "", exception: !!e && !seulementPlus, tsp: tsps[0] || null, tsps, motif: mo ? mo[1] : "", motifCle: e && e.motif || "", plus };
  }
  // Heures d'un quart pour une date : exception (heures saisies), mode hybride H1 (MRC ou autoroutier), heures de la rotation, défauts
  function heuresJour(code, iso, src = affichee()) {
    const e = iso && (src.exceptions || {})[iso];
    if (e && e.debut && e.fin) return [e.debut, e.fin];
    if (!["J", "S", "N"].includes(code)) return null;
    const c = src.config || {};
    if (c.hybride && iso) {
      const fds = [0, 6].includes(new Date(iso + "T12:00").getDay());
      // H1 de base (MRC) : 9 h en semaine (7-16, 15-00, 23-08), 12 h la fin de semaine (7-19, 19-7). Poste autoroutier : décalé de 30 min.
      if (c.autoroute) return { J: fds ? ["06:30", "18:30"] : ["06:30", "15:30"], N: fds ? ["18:30", "06:30"] : ["22:30", "07:30"], S: ["14:30", "23:30"] }[code];
      return { J: fds ? ["07:00", "19:00"] : ["07:00", "16:00"], N: fds ? ["19:00", "07:00"] : ["23:00", "08:00"], S: ["15:00", "00:00"] }[code];
    }
    return (c.heures && c.heures[code]) || HEURES_DEFAUT[code];
  }
  const heuresDe = (code, src = affichee(), iso = null) => { const h = heuresJour(code, iso, src); return h ? `${h[0]} – ${h[1]}` : ""; };
  const dureeH = (h) => { if (!h) return 0; const [a, b] = h.map((t) => { const [x, y] = t.split(":").map(Number); return x * 60 + y; }); let d = b - a; if (d <= 0) d += 1440; return d / 60; };
  function chargerDonneesHoraire(data) {
    hr.config = data && data.config && data.config.cycle ? data.config : null;
    hr.exceptions = (data && data.exceptions) || {};
    const c = data && data.conjoint;
    hr.conj = c ? { nom: c.nom || "Conjoint·e", nomMoi: c.nomMoi || "", config: c.config && c.config.cycle ? c.config : null, exceptions: c.exceptions || {} } : null;
    if (!hr.conj) hr.cible = "moi";
    hr.chargé = true;
  }

  async function chargerMonHoraire() {
    if (hr.chargé) return;
    const { data, error } = await sb.from("horaires").select("config, exceptions, conjoint").eq("user_id", etat.profil.id).maybeSingle();
    if (error) throw error;
    chargerDonneesHoraire(data);
  }

  /* ---------------- Messagerie (BÊTA) : conversations entre l'administrateur et chaque policier ---------------- */
  const msg = { comptes: null, admin: null, autre: null, fil: [], canal: null, sondage: null };
  const estAdmin = () => etat.profil && etat.profil.role === "admin";
  const heureFr = (d) => new Date(d).toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" });
  const jourFr = (d) => {
    const x = new Date(d), auj = new Date(), hier = new Date(Date.now() - 86400000);
    if (x.toDateString() === auj.toDateString()) return "Aujourd'hui";
    if (x.toDateString() === hier.toDateString()) return "Hier";
    return x.toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
  };

  async function compterMessages() {
    // messagerie retirée : zéro message, mais on le dit à la pastille pour qu'elle puisse s'effacer
    try { compteurs.messages = 0; majPastille(); effacerNotifsAffichees(); } catch { /* pas encore prêt */ }
    return;
    if (!etat.profil) return 0;
    const { count } = await sb.from("messages").select("id", { count: "exact", head: true }).eq("destinataire", etat.profil.id).is("lu_le", null);
    const b = $("#badge-messages");
    b.textContent = count > 99 ? "99+" : count || "";
    b.hidden = !count;
    const bn = $("#beta-nav"); if (bn) bn.hidden = !!count;
    compteurs.messages = count || 0;
    majPastille();
    const carte = $("#ac-msg");
    carte.hidden = !count;
    if (count) carte.innerHTML = `<b>${count}</b><span>nouveau${count > 1 ? "x" : ""} message${count > 1 ? "s" : ""}</span><i>Lire ›</i>`;
    carte.classList.toggle("urgent", !!count);
    return count || 0;
  }

  // Messages en direct (Supabase Realtime)
  function ecouterMessages() {
    return; // messagerie retirée
    if (msg.canal || !etat.profil) return;
    const moi = etat.profil.id;
    msg.canal = sb.channel("messages-" + moi)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `destinataire=eq.${moi}` }, (e) => nouveauMessage(e.new))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `expediteur=eq.${moi}` }, (e) => {
        const m = msg.fil.find((x) => x.id === e.new.id);
        if (m) { m.lu_le = e.new.lu_le; rendreFil(false); }
      })
      .subscribe();
  }
  function nouveauMessage(m) {
    const ouvert = etat.vue === "messages" && !$("#chat-vue").hidden && msg.autre && m.expediteur === msg.autre.id && document.visibilityState === "visible";
    if (ouvert) {
      if (!msg.fil.some((x) => x.id === m.id)) msg.fil.push(m);
      rendreFil(true);
      sb.rpc("conversation_lue", { p_autre: m.expediteur }).then(compterMessages);
    } else {
      compterMessages();
      if (etat.vue === "messages" && !$("#conv-vue").hidden) chargerConversations();
      toast("Nouveau message");
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !etat.profil || etat.profil.statut !== "approuve") return;
    compterMessages();
    if (estAdmin()) compterAttente();
    if (etat.vue === "messages" && msg.autre && !$("#chat-vue").hidden) ouvrirConversation(msg.autre.id, false);
  });

  async function comptesApprouves() {
    if (!msg.comptes) {
      const { data } = await sb.rpc("admin_comptes");
      msg.comptes = (data || []).filter((c) => c.id !== etat.profil.id);
    }
    return msg.comptes;
  }
  const nomCompte = (c) => (c ? c.nom_complet || c.email : "Compte supprimé");

  async function initMessages() {
    ecouterMessages();
    if (estAdmin()) {
      if (msg.ouvrir) { const id = msg.ouvrir; msg.ouvrir = null; return ouvrirConversation(id, true); }
      if (msg.autre && !$("#chat-vue").hidden) return ouvrirConversation(msg.autre.id, false);
      afficherListeConversations();
    } else {
      if (!msg.admin) {
        const { data } = await sb.rpc("contact_admin");
        msg.admin = (data && data[0]) || { id: null, nom: "Administrateur" };
      }
      ouvrirConversation(msg.admin.id, true);
    }
  }

  async function afficherListeConversations() {
    msg.autre = null;
    $("#chat-vue").hidden = true;
    $("#conv-vue").hidden = false;
    const comptes = await comptesApprouves();
    $("#conv-nouveau").innerHTML = `<option value="">+ Nouvelle conversation…</option>` + comptes
      .filter((c) => c.statut === "approuve")
      .sort((a, b) => nomCompte(a).localeCompare(nomCompte(b), "fr"))
      .map((c) => `<option value="${c.id}">${esc((c.grade ? c.grade + " " : "") + nomCompte(c))}${c.matricule ? " · " + esc(c.matricule) : ""}</option>`).join("");
    chargerConversations();
  }

  async function chargerConversations() {
    const moi = etat.profil.id;
    const { data, error } = await sb.from("messages").select("id, expediteur, destinataire, contenu, cree_le, lu_le").order("cree_le", { ascending: false }).limit(1000);
    const el = $("#conv-liste");
    if (error) { el.innerHTML = `<li class="vide">${esc(traduireErreur(error))}</li>`; return; }
    const convs = new Map();
    for (const m of data || []) {
      const autre = m.expediteur === moi ? m.destinataire : m.expediteur;
      if (!autre) continue;
      if (!convs.has(autre)) convs.set(autre, { autre, dernier: m, nonLus: 0 });
      if (m.destinataire === moi && !m.lu_le) convs.get(autre).nonLus++;
    }
    const comptes = await comptesApprouves();
    const liste = [...convs.values()];
    const urls = await urlsAvatars(liste.map((c) => (comptes.find((x) => x.id === c.autre) || {}).avatar_path));
    $("#conv-resume").textContent = liste.length ? `${liste.length} conversation${liste.length > 1 ? "s" : ""}` : "";
    el.innerHTML = liste.length ? liste.map((c, i) => {
      const p = comptes.find((x) => x.id === c.autre) || { nom_complet: "Compte supprimé" };
      const deMoi = c.dernier.expediteur === moi;
      return `<li><button class="conv ${c.nonLus ? "non-lu" : ""}" data-conv="${c.autre}">
        ${htmlAvatar(p, urls[i])}
        <span class="conv-txt"><span class="conv-haut"><b>${esc(nomCompte(p))}</b><small>${esc(jourFr(c.dernier.cree_le) === "Aujourd'hui" ? heureFr(c.dernier.cree_le) : jourFr(c.dernier.cree_le))}</small></span>
        <span class="conv-apercu">${deMoi ? "Vous : " : ""}${esc(c.dernier.contenu.slice(0, 90))}</span></span>
        ${c.nonLus ? `<b class="conv-badge">${c.nonLus}</b>` : ""}
      </button></li>`;
    }).join("") : `<li class="vide">Aucune conversation. Choisissez un policier ci-dessus pour lui écrire.</li>`;
    $$("[data-conv]", el).forEach((b) => b.addEventListener("click", () => ouvrirConversation(b.dataset.conv, true)));
  }
  $("#conv-nouveau").addEventListener("change", (e) => { if (e.target.value) ouvrirConversation(e.target.value, true); e.target.value = ""; });

  async function ouvrirConversation(id, defiler) {
    const moi = etat.profil.id;
    $("#conv-vue").hidden = true;
    $("#chat-vue").hidden = false;
    $("#chat-retour").hidden = !estAdmin();
    let personne;
    if (estAdmin()) {
      const p = (await comptesApprouves()).find((x) => x.id === id) || { id, nom_complet: "Compte supprimé" };
      personne = { id, nom: nomCompte(p), sous: [p.grade, p.corps_police].filter(Boolean).join(" · "), profil: p };
    } else {
      personne = { id: msg.admin.id, nom: msg.admin.nom, sous: "Administrateur" + (msg.admin.grade ? " · " + msg.admin.grade : ""), profil: { nom_complet: msg.admin.nom } };
    }
    msg.autre = personne;
    $("#chat-nom").textContent = personne.nom;
    $("#chat-sous").textContent = personne.sous;
    const [url] = estAdmin() ? await urlsAvatars([personne.profil.avatar_path]) : [null];
    $("#chat-avatar").innerHTML = url ? `<img src="${esc(url)}" alt="">` : esc(initiales(personne.profil));
    if (!estAdmin() && personne.id) {
      $("#chat-avatar").dataset.av = personne.id; delete $("#chat-avatar").dataset.avOk;
      hydraterPastilles($("#chat-avatar").parentElement);
    }
    if (!id) { msg.fil = []; rendreFil(true); return; }
    const { data, error } = await sb.from("messages").select("id, expediteur, destinataire, contenu, cree_le, lu_le")
      .or(`and(expediteur.eq.${moi},destinataire.eq.${id}),and(expediteur.eq.${id},destinataire.eq.${moi})`)
      .order("cree_le", { ascending: true }).limit(500);
    if (error) return toast(traduireErreur(error));
    msg.fil = data || [];
    rendreFil(defiler);
    if (msg.fil.some((m) => m.destinataire === moi && !m.lu_le)) {
      await sb.rpc("conversation_lue", { p_autre: id });
      compterMessages();
    }
    clearInterval(msg.sondage);
    msg.sondage = setInterval(() => { if (etat.vue === "messages" && !$("#chat-vue").hidden && document.visibilityState === "visible") rafraichirFil(); else clearInterval(msg.sondage); }, 20000);
  }
  async function rafraichirFil() {
    const moi = etat.profil.id, id = msg.autre && msg.autre.id;
    if (!id) return;
    const { data } = await sb.from("messages").select("id, expediteur, destinataire, contenu, cree_le, lu_le")
      .or(`and(expediteur.eq.${moi},destinataire.eq.${id}),and(expediteur.eq.${id},destinataire.eq.${moi})`)
      .order("cree_le", { ascending: true }).limit(500);
    if (!data) return;
    const nouveau = data.length !== msg.fil.length;
    msg.fil = data;
    rendreFil(nouveau);
    if (data.some((m) => m.destinataire === moi && !m.lu_le)) { await sb.rpc("conversation_lue", { p_autre: id }); compterMessages(); }
  }

  function rendreFil(defiler) {
    const moi = etat.profil.id, el = $("#chat-fil");
    if (!msg.fil.length) {
      el.innerHTML = `<p class="chat-vide">${estAdmin() ? "Écrivez le premier message." : "Écrivez à l'administrateur. Il vous répondra ici."}</p>`;
      return;
    }
    let html = "", jour = "";
    const dernierDeMoi = [...msg.fil].reverse().find((m) => m.expediteur === moi);
    msg.fil.forEach((m, i) => {
      const j = jourFr(m.cree_le);
      if (j !== jour) { jour = j; html += `<div class="chat-jour">${esc(j)}</div>`; }
      const mien = m.expediteur === moi;
      const suivant = msg.fil[i + 1];
      const groupe = suivant && suivant.expediteur === m.expediteur && jourFr(suivant.cree_le) === j;
      html += `<div class="bulle ${mien ? "moi" : "eux"} ${groupe ? "groupe" : ""}"><span class="bulle-txt">${esc(m.contenu)}</span><span class="bulle-heure">${esc(heureFr(m.cree_le))}</span></div>`;
      if (m === dernierDeMoi) html += `<div class="chat-statut">${m.lu_le ? "Lu à " + esc(heureFr(m.lu_le)) : m.id < 0 ? "Envoi…" : "Envoyé"}</div>`;
    });
    el.innerHTML = html;
    if (defiler) el.scrollTop = el.scrollHeight;
  }

  // Zone de saisie : grandit avec le texte, Entrée envoie sur ordinateur (Maj+Entrée = nouvelle ligne)
  const zone = $("#chat-texte");
  zone.addEventListener("input", () => { zone.style.height = "auto"; zone.style.height = Math.min(zone.scrollHeight, 140) + "px"; });
  zone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); $("#chat-form").requestSubmit(); }
  });
  $("#chat-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const texte = zone.value.trim();
    if (!texte || !msg.autre) return;
    if (!msg.autre.id) return toast("Aucun administrateur disponible");
    const temp = { id: -Date.now(), expediteur: etat.profil.id, destinataire: msg.autre.id, contenu: texte, cree_le: new Date().toISOString(), lu_le: null };
    msg.fil.push(temp);
    zone.value = ""; zone.style.height = "auto";
    rendreFil(true);
    const { data, error } = await sb.rpc("envoyer_message", { p_contenu: texte, p_destinataire: estAdmin() ? msg.autre.id : null });
    const i = msg.fil.indexOf(temp);
    if (error) {
      if (i >= 0) msg.fil.splice(i, 1);
      zone.value = texte;
      rendreFil(true);
      return toast(traduireErreur(error));
    }
    if (i >= 0) msg.fil[i] = data;
    rendreFil(true);
  });
  $("#chat-retour").addEventListener("click", () => { clearInterval(msg.sondage); afficherListeConversations(); });

  function ecrireA(id) {
    afficherVue("messages");
    setTimeout(() => ouvrirConversation(id, true), 50);
  }

  /* ---------------- Réglage : partage de la rotation avec le poste (désactivé par défaut, Loi 25 art. 9.1) ---------------- */
  const partageActif = () => !!etat.profil && etat.profil.partage_poste === true;
  function majReglagePartage() {
    const actif = partageActif();
    $("#rg-partage-poste").checked = actif;
    const etatTxt = $("#hr-partage-etat");
    if (etatTxt) etatTxt.textContent = actif ? "Votre rotation est partagée avec votre poste." : "Le partage de votre rotation avec votre poste est désactivé.";
  }
  $("#rg-partage-poste").addEventListener("change", async (e) => {
    const actif = e.target.checked;
    const { error } = await sb.rpc("regler_partage_poste", { p_actif: actif });
    if (error) { e.target.checked = !actif; return toast(traduireErreur(error)); }
    etat.profil.partage_poste = actif;
    majReglagePartage();
    toast(actif ? "Rotation partagée avec votre poste" : "Rotation retirée du partage avec votre poste");
  });

  /* ---------------- Notifications (Web Push) ---------------- */
  const pushPossible = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const estIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const estInstallee = () => estAppIOS || window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  function cleVapid() {
    const b = C.vapidPublic.replace(/-/g, "+").replace(/_/g, "/");
    const brut = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
    return Uint8Array.from(brut, (c) => c.charCodeAt(0));
  }
  async function abonnementActuel() {
    if (!pushPossible()) return null;
    const reg = await navigator.serviceWorker.ready;
    return reg.pushManager.getSubscription();
  }
  async function enregistrerAbonnement(abo) {
    const j = abo.toJSON();
    const { error } = await sb.from("push_abonnements").upsert({
      user_id: etat.profil.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
      appareil: navigator.userAgent.slice(0, 200),
    }, { onConflict: "endpoint" });
    if (error) throw error;
  }
  async function majBlocsNotif() {
    const blocs = $$("[data-notif]");
    let etatTxt, libelle, actif = false, desactive = false;
    if (estAppIOS) {
      etatTxt = "Les notifications ne sont pas encore offertes dans l'app iPhone et iPad. Pour les recevoir, utilisez le site ajouté à l'écran d'accueil.";
      libelle = "Bientôt"; desactive = true;
    } else if (!pushPossible()) {
      if (estIOS() && !estInstallee()) { etatTxt = "Sur iPhone, ajoutez d'abord l'app à l'écran d'accueil (tuile App de l'accueil), puis ouvrez-la à partir de son icône."; libelle = "Comment faire"; }
      else { etatTxt = "Ce navigateur ne permet pas les notifications."; libelle = "Non offert"; desactive = true; }
    } else if (Notification.permission === "denied") {
      etatTxt = "Notifications bloquées. Autorisez-les dans les réglages du navigateur ou du téléphone pour ce site."; libelle = "Bloquées"; desactive = true;
    } else {
      const abo = await abonnementActuel().catch(() => null);
      actif = !!abo && Notification.permission === "granted";
      etatTxt = actif ? "Activées sur cet appareil." : "Rappels de quart, annonces et réponses au forum, même app fermée.";
      libelle = actif ? "Désactiver" : "Activer";
    }
    blocs.forEach((b) => {
      $(".notif-etat", b).textContent = etatTxt;
      const btn = $(".notif-bouton", b);
      btn.textContent = libelle;
      btn.disabled = desactive;
      btn.classList.toggle("btn-ok", !actif && !desactive);
      btn.classList.toggle("btn-secondaire", actif || desactive);
      b.classList.toggle("actif", actif);
      b.hidden = b.classList.contains("compact") && actif; // dans Messages, on cache le rappel une fois activé
    });
    if ($("#notif-prefs")) { $("#notif-prefs").hidden = !actif; if (actif) chargerPrefsNotif().catch(() => {}); }
  }
  async function basculerNotifications() {
    if (!pushPossible()) {
      if (estIOS() && !estInstallee()) afficherVue("aide");
      return;
    }
    try {
      const abo = await abonnementActuel();
      if (abo && Notification.permission === "granted") {
        await sb.from("push_abonnements").delete().eq("endpoint", abo.endpoint);
        await abo.unsubscribe();
        toast("Notifications désactivées sur cet appareil");
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") { toast("Notifications non autorisées"); return majBlocsNotif(); }
        const reg = await navigator.serviceWorker.ready;
        const nouvel = abo || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cleVapid() });
        await enregistrerAbonnement(nouvel);
        toast("Notifications activées");
      }
    } catch (e) { toast(traduireErreur(e)); }
    majBlocsNotif();
  }
  $$("[data-notif] .notif-bouton").forEach((b) => b.addEventListener("click", basculerNotifications));
  // Préférences par type (Réglages) et notification test
  async function chargerPrefsNotif() {
    const zone = $("#notif-prefs"); if (!zone) return;
    const { data } = await sb.from("push_preferences").select("rappels, annonces, echanges, forum").maybeSingle();
    $$("[data-pref]", zone).forEach((c) => { c.checked = data ? data[c.dataset.pref] !== false : true; });
  }
  $$("#notif-prefs [data-pref]").forEach((c) => c.addEventListener("change", async () => {
    const prefs = Object.fromEntries($$("#notif-prefs [data-pref]").map((x) => [x.dataset.pref, x.checked]));
    const { error } = await sb.from("push_preferences").upsert({ user_id: etat.profil.id, ...prefs, modifie_le: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) { toast(traduireErreur(error)); c.checked = !c.checked; return; }
    toast(c.checked ? "Activé" : "Désactivé");
  }));
  if ($("#notif-test")) $("#notif-test").addEventListener("click", async (e) => {
    const b = e.currentTarget; b.disabled = true;
    const { error } = await sb.rpc("notif_test");
    toast(error ? traduireErreur(error) : "Notification envoyée : elle devrait arriver dans quelques secondes");
    setTimeout(() => { b.disabled = false; }, 8000);
  });
  // À chaque connexion, on s'assure que l'appareil déjà autorisé est bien enregistré
  async function verifierAbonnement() {
    try {
      if (!pushPossible() || Notification.permission !== "granted") return majBlocsNotif();
      const abo = await abonnementActuel();
      if (abo) await enregistrerAbonnement(abo);
    } catch { /* sans gravité */ }
    majBlocsNotif();
  }
  // Clic sur une notification alors que l'app est déjà ouverte
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => {
    const cible = e.data && e.data.aller && e.data.aller.replace("#", "");
    if (!cible || !etat.profil || etat.profil.statut !== "approuve") return;
    if (cible.startsWith("annonce=")) { afficherVue("accueil"); ouvrirAnnonceParId(cible.slice(8)); return; }
    afficherVue(cible === "admin" && !estAdmin() ? "accueil" : cible);
  });
  // Pastille sur l'icône de l'app : messages non lus + demandes en attente (admin)
  // On attend d'avoir les deux chiffres avant de toucher à la pastille, pour ne jamais l'effacer par erreur
  const compteurs = { messages: null, demandes: null };
  // À l'ouverture de l'app : on retire les notifications déjà affichées dans le centre de notifications
  function effacerNotifsAffichees() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.getRegistration().then((reg) => reg && reg.getNotifications && reg.getNotifications())
      .then((liste) => (liste || []).forEach((n) => n.close())).catch(() => {});
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && etat.profil) { effacerNotifsAffichees(); majPastille(); } });
  function majPastille() {
    if (compteurs.messages === null || (estAdmin() && compteurs.demandes === null)) return;
    const total = compteurs.messages + (estAdmin() ? compteurs.demandes : 0);
    try {
      if (total > 0 && navigator.setAppBadge) navigator.setAppBadge(total).catch(() => {});
      else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
    } catch { /* non offert sur cet appareil */ }
  }

  /* ---------------- Accueil ---------------- */
  // Accueil : recherche globale (sections de l'app, articles de loi, municipalités)
  const SECTIONS_RECHERCHE = [
    ["Horaire", "horaire rotation quart calendrier conge vacances", "horaire"], ["Carte", "carte borne kilometre route position", "carte"],
    ["Lois", "lois csr code securite routiere article", "csr"], ["Table des vitesses", "vitesse amende points grand exces", "vitesse"],
    ["Frais et contribution", "frais contribution amende tarif", "frais"], ["Feuille de poste", "feuille pad poste aide memoire", "feuille"],
    ["Forum", "forum discussion", "forum"], ["Idées et sondages", "idees sondages vote", "idees"],
    ["Corps de police et territoires", "corps police territoire municipal autochtone", "corps"], ["Mon compte", "compte profil photo mot de passe", "compte"],
    ["Réglages", "reglages theme style notifications nuit", "reglages"], ["Favoris des lois", "favoris etoile", "favoris"],
    ["Ma paie", "paie salaire talon remuneration", "paie"], ["Banques", "banques soldes heures vacances", "banques"], ["Temps supplémentaire", "temps supplementaire ts reclamation", "ts"],
    ["Compte de dépenses", "depenses repas kilometrage reclamation", "depenses"], ["Retraite", "retraite rente rrmsq", "retraite"], ["Contrat de travail", "contrat convention collective clause", "convention"],
    ["Météo et 511", "meteo soleil 511 entraves circulation travaux", "meteo"], ["Bien-être et soutien", "soutien bien etre aide psychologique", "soutien"], ["Mes rabais", "mes rabais entreprises commerces promotions promo offres quebecoises policiers encourager achat local", "entreprises"], ["À propos et mises à jour", "a propos version historique mises a jour nouveautes", "apropos"], ["Comparer les conventions", "comparer conventions collectives salaire classement canada grc opp spvm toronto vancouver", "comparatif"],
  ];
  let rechMinuteur;
  $("#ac-q").addEventListener("input", () => { clearTimeout(rechMinuteur); rechMinuteur = setTimeout(rechercheGlobale, 180); });
  async function rechercheGlobale() {
    const brut = $("#ac-q").value.trim(), q = norm(brut).replace(/^(art(icle)?\.?\s*)/, "");
    const el = $("#ac-resultats");
    if (q.length < 2) { el.hidden = true; el.innerHTML = ""; return; }
    const res = [];
    for (const [nom, mots, cible] of SECTIONS_RECHERCHE.filter((x) => FEUILLE_OFFERTE || x[2] !== "feuille")) {
      if (cible === "convention" && !accesConvention()) continue;
      if (["paie", "banques", "depenses", "retraite"].includes(cible) && !estSQ()) continue;
      if (norm(nom).includes(q) || mots.split(" ").some((m) => m.startsWith(q))) res.push({ g: "Sections", titre: nom, sous: "Ouvrir", agir: () => (cible === "frais" ? (afficherVue("csr"), ongletLois("frais")) : cible === "favoris" ? (afficherVue("csr"), ongletLois("favoris")) : allerA(cible)) });
    }
    const estNumero = /^\d+(\.\d+)*$/.test(q);
    try {
      const lois = estNumero ? [["csr", "csr.json"], ["criminel", "lois/criminel.json"]] : [["csr", "csr.json"]];
      for (const [cle, fichier] of lois) {
        const brutLoi = await charger(fichier);
        const arts = Array.isArray(brutLoi) ? brutLoi : brutLoi.articles;
        const trouves = estNumero
          ? arts.filter((x) => x.numero === q || x.numero.startsWith(q + ".")).slice(0, 4)
          : q.length >= 3 ? arts.filter((x) => norm(x.section || "").includes(q) || norm(x.texte).includes(q)).slice(0, 4) : [];
        for (const x of trouves) res.push({ g: "Articles de loi", titre: `${LOIS[cle].court} art. ${x.numero}`, sous: (x.section || x.texte).replace(/\s+/g, " ").slice(0, 90), agir: () => { afficherVue("csr"); ouvrirFavori(cle, x.numero); } });
      }
    } catch { /* données non disponibles */ }
    if (!estNumero && q.length >= 2) {
      try {
        const idx = await charger("municipalites.json");
        const munis = idx.municipalites.filter((m) => norm(m[0]).startsWith(q) || (q.length >= 3 && norm(m[0]).includes(q))).slice(0, 5);
        for (const m of munis) res.push({ g: "Municipalités", titre: m[0], sous: `MRC ${m[2]} · code ${m[1]}${m[5] ? " · desservie par la SQ" : ""}`, agir: () => { afficherVue("carte"); setTimeout(() => etat.placer && etat.placer(m[4], m[3], m[0], 12), 450); } });
      } catch { /* facultatif */ }
    }
    if ($("#ac-q").value.trim() !== brut) return; // une autre recherche a commencé
    el.hidden = false;
    if (!res.length) { el.innerHTML = `<p class="aide">Aucun résultat pour « ${esc(brut)} ».</p>`; return; }
    let groupe = "";
    el.innerHTML = res.map((r, i) => {
      const tete = r.g !== groupe ? `<h4>${esc(r.g)}</h4>` : ""; groupe = r.g;
      return `${tete}<button type="button" data-res="${i}"><b>${esc(r.titre)}</b><small>${esc(r.sous)}</small></button>`;
    }).join("");
    $$("[data-res]", el).forEach((b) => b.addEventListener("click", () => { const r = res[+b.dataset.res]; $("#ac-q").value = ""; el.hidden = true; r.agir(); }));
  }

  // Accueil : entraves Québec 511 autour de la position (calcul fait sur l'appareil)
  function kmEntre(a, b) {
    const R = 6371, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function pointsGeo(g) {
    if (!g) return [];
    if (g.type === "Point") return [g.coordinates];
    if (g.type === "LineString" || g.type === "MultiPoint") return g.coordinates;
    if (g.type === "MultiLineString" || g.type === "Polygon") return g.coordinates.flat();
    if (g.type === "MultiPolygon") return g.coordinates.flat(2);
    return [];
  }
  // Accueil : entraves Québec 511 sur le territoire de l'unité du membre, actualisées automatiquement.
  // Aucune localisation : le territoire vient du profil (poste SQ, poste autoroutier ou corps municipal/autochtone).
  const t511 = { terr: null, cle: "", minuteur: null, enCours: false, tout: false, liste: [] };
  const ACTU_511_MS = 3 * 60 * 1000;
  function distSegmentKm(p, a, b) {
    // Distance approximative (projection locale) entre un point et un segment, en km
    const kx = 111.32 * Math.cos(p[1] * Math.PI / 180), ky = 110.57;
    const ax = (a[0] - p[0]) * kx, ay = (a[1] - p[1]) * ky, bx = (b[0] - p[0]) * kx, by = (b[1] - p[1]) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    return Math.hypot(ax + t * dx, ay + t * dy);
  }
  function lignesDe(g) {
    if (!g) return [];
    if (g.type === "LineString") return [g.coordinates];
    if (g.type === "MultiLineString") return g.coordinates;
    return [];
  }
  async function territoire511() {
    const p = etat.profil || {};
    const corps = (p.corps_police || "").trim(), unite = (p.unite || "").trim();
    const cle = corps + "|" + unite;
    if (t511.cle === cle && t511.terr !== null) return t511.terr;
    let terr = false;
    if (/s[ûu]ret[ée] du qu[ée]bec/i.test(corps) && unite) {
      const bureaux = await charger("sq_bureaux.geojson");
      const f = bureaux.features.find((x) => norm(nomBureau(x.properties.NOM_ENT || "")) === norm(unite) || norm(x.properties.NOM_UNIT || "") === norm(unite))
        || bureaux.features.find((x) => norm(nomBureau(x.properties.NOM_ENT || "")).includes(norm(unite)));
      if (f) {
        const pp = f.properties, auto = pp.CAT_UNIT === "Poste autoroutier";
        const fc = await charger(auto ? "sq_autoroutier.geojson" : "sq_postes.geojson");
        const fs = fc.features.filter((x) => x.properties.NOM_UNIT === pp.NOM_UNIT);
        if (fs.length) terr = { nom: nomBureau(pp.NOM_ENT), auto, fs };
      }
    } else if (corps) {
      if (!etat.corps) await chargerCorps();
      const c = (etat.corps || []).find((x) => norm(x.nom) === norm(corps));
      if (c && (c.municipalites || []).length) {
        const toutes = await charger("municipalites_hors_sq.geojson");
        const fs = toutes.features.filter((x) => c._munis.has(norm(x.properties.nom)));
        if (fs.length) terr = { nom: c.nom, auto: false, fs };
      }
    }
    t511.cle = cle; t511.terr = terr;
    return terr;
  }
  function dansTerritoire(f, terr) {
    const pts = pointsGeo(f.geometry);
    if (!pts.length) return false;
    if (terr.auto) {
      // Poste autoroutier : entrave à moins de 1 km d'un tronçon patrouillé
      return pts.some((pt) => terr.fs.some((t) => lignesDe(t.geometry).some((l) => {
        for (let i = 1; i < l.length; i++) if (distSegmentKm(pt, l[i - 1], l[i]) <= 1) return true;
        return false;
      })));
    }
    return pts.some((pt) => terr.fs.some((t) => {
      const bb = bbox(t.geometry);
      return pt[0] >= bb[0] && pt[0] <= bb[2] && pt[1] >= bb[1] && pt[1] <= bb[3] && dansGeometrie(pt[0], pt[1], t.geometry);
    }));
  }
  // Texte du 511 : les balises (ex. <br/>) deviennent des séparateurs lisibles
  const texte511 = (t) => String(t).replace(/<br\s*\/?>/gi, " · ").replace(/<[^>]+>/g, "").replace(/(\s*·\s*)+/g, " · ").replace(/^\s*·\s*|\s*·\s*$/g, "").trim();
  function rendre511() {
    const liste = $("#ac-511-liste"), max = 2;
    const vus = t511.tout ? t511.liste : t511.liste.slice(0, max);
    liste.hidden = !vus.length;
    liste.innerHTML = vus.map((x, i) => `<li><button type="button" data-511="${i}">
        <span class="genre-511 ${esc(x.p.genre || "")}">${x.p.genre === "chantier" ? "Travaux" : "Avertissement"}${x.p.route ? " · route " + esc(x.p.route) : ""}</span>
        <b>${esc(x.p.titre || x.p.travaux || "Entrave")}</b>
        <small>${esc([x.p.lieu, x.p.municipalite, x.p.direction].filter(Boolean).map(texte511).join(" · "))}</small></button></li>`).join("")
      + (t511.liste.length > max ? `<li class="ac-511-plus"><button type="button" id="ac-511-plus">${t511.tout ? "Voir moins" : `Voir plus (${t511.liste.length - max} autre${t511.liste.length - max > 1 ? "s" : ""})`}</button></li>` : "");
    $$("[data-511]", liste).forEach((btn) => btn.addEventListener("click", () => {
      const x = t511.liste[+btn.dataset["511"]];
      afficherVue("carte");
      setTimeout(() => {
        const c = $("#c-511"); if (c && !c.checked) { c.checked = true; c.dispatchEvent(new Event("change")); }
        if (etat.placer) etat.placer(x.pt[1], x.pt[0], x.p.titre || "Entrave Québec 511", 14);
      }, 400);
    }));
    const plus = $("#ac-511-plus");
    if (plus) plus.addEventListener("click", () => { t511.tout = !t511.tout; rendre511(); });
  }
  async function charger511(silencieux) {
    if (t511.enCours) return;
    const etatEl = $("#ac-511-etat"), b = $("#ac-511-btn");
    t511.enCours = true; b.disabled = true;
    if (!silencieux || !t511.liste.length) etatEl.textContent = "Chargement des entraves…";
    try {
      const terr = await territoire511();
      if (!terr) {
        $("#ac-511-titre").textContent = "Circulation · Québec 511";
        etatEl.textContent = "Territoire de votre unité introuvable. Indiquez votre corps de police et votre poste dans Mon compte pour voir les entraves de votre secteur.";
        $("#ac-511-liste").hidden = true; return;
      }
      $("#ac-511-titre").innerHTML = `Circulation · Québec 511<small>${esc(terr.nom)}</small>`;
      const { data, error } = await sb.functions.invoke("trafic-511", { method: "GET" });
      if (error || !data || !data.features) {
        etatEl.textContent = t511.liste.length ? "Québec 511 ne répond pas. Nouvel essai dans quelques minutes." : "Québec 511 ne répond pas pour le moment. Nouvel essai dans quelques minutes.";
        return;
      }
      const rang = (x) => (x.p.genre === "chantier" ? 1 : 0);
      t511.liste = data.features.filter((f) => dansTerritoire(f, terr)).map((f) => ({ p: f.properties || {}, pt: pointsGeo(f.geometry)[0] }))
        .sort((a, c) => rang(a) - rang(c) || String(a.p.route || "").localeCompare(String(c.p.route || ""), "fr", { numeric: true }));
      const n = t511.liste.length, heure = new Date().toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" });
      etatEl.textContent = n ? `${n} entrave${n > 1 ? "s" : ""} sur votre territoire · à jour à ${heure}, actualisé automatiquement` : `Aucune entrave signalée sur votre territoire · vérifié à ${heure}`;
      rendre511();
    } catch (e) {
      console.warn(e);
      etatEl.textContent = "Impossible de charger les entraves pour le moment.";
    } finally { t511.enCours = false; b.disabled = false; }
  }
  function demarrer511() {
    charger511(false);
    clearInterval(t511.minuteur);
    t511.minuteur = setInterval(() => {
      if (etat.vue !== "accueil" || $("#ecran-app").hidden) { clearInterval(t511.minuteur); t511.minuteur = null; return; }
      if (document.visibilityState === "visible") charger511(true);
    }, ACTU_511_MS);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && etat.vue === "accueil" && t511.minuteur) charger511(true);
  });
  $("#ac-511-btn").addEventListener("click", () => charger511(false));

  // Dates limites du contrat de travail SQ (art. 23, 24, 10.15) affichées à l'accueil
  function echeancesSQ() {
    const auj = aujourdhuiISO(), an = +auj.slice(0, 4), res = [];
    const jours = (iso) => Math.round((jourUTC(iso) - jourUTC(auj)));
    const ajouter = (debutAff, limite, titre, detail, urgent) => { if (auj >= debutAff && auj <= limite) res.push({ limite, titre, detail, j: jours(limite), urgent }); };
    ajouter(`${an}-01-01`, `${an}-03-15`, "Choix des vacances d'été", "Pour la période du 1ᵉʳ avril au 30 septembre, attribuées par ancienneté (23.06 a).");
    ajouter(`${an}-07-01`, `${an}-09-15`, "Choix des vacances d'hiver et des Fêtes", "Pour la période du 1ᵉʳ octobre au 31 mars et les Fêtes, attribuées par ancienneté (23.06 b, 24.01 d).");
    ajouter(`${an}-09-16`, `${an}-10-31`, "Vacances pendant les Fêtes : dernière chance", "Demande au supérieur immédiat au plus tard le 31 octobre, au premier qui la fait (24.01 e).", true);
    ajouter(`${an}-11-01`, `${an}-11-30`, "Horaire des Fêtes", "Congé de Noël (22 au 28 déc.) ou du Jour de l'An (29 déc. au 4 janv.); horaire affiché au plus tard le 30 novembre (24.02).");
    // Changement d'heure : 2ᵉ dimanche de mars
    const m = new Date(an, 2, 1), dim = 1 + ((7 - m.getDay()) % 7) + 7;
    const heure = `${an}-03-${String(dim).padStart(2, "0")}`;
    ajouter(isoPlus(heure, -10), heure, "Passage à l'heure avancée", "Si vous travaillez cette nuit-là, l'heure non travaillée se remet la journée même (10.15).");
    if (etat.paie && etat.paie.date_entree) {
      try {
        const B = banquesSQ();
        // Rappel quand il reste moins de 3 fois plus de jours que de jours de congé à placer (au-delà de ce qui est reportable)
        const base = B.type === "12" ? 12 : 9;
        const rappel = (soldeH, reportable, fin, titre, regle, cle) => {
          const aPlacer = Math.max(0, soldeH - reportable), joursConge = aPlacer / base, joursRestants = jourUTC(fin) - jourUTC(auj) + 1;
          if (aPlacer > 0 && joursRestants > 0 && joursRestants < 3 * joursConge) {
            res.push({ limite: fin, titre, detail: `Il vous reste ${fmtJH(aPlacer, base)} à placer (${Math.ceil(joursConge)} jour${Math.ceil(joursConge) > 1 ? "s" : ""}) et ${joursRestants} jours pour les prendre. ${regle}`, j: joursRestants - 1, urgent: true, cle, aPlacer, base });
          }
        };
        rappel(B.fer.soldeFin, 12, B.fer.fin, "Fériés à planifier", "Au plus 12 h peuvent être reportées ou payées au 31 décembre (23.17 c).", "fer");
        rappel(B.vac.soldeFin, 36, B.vac.fin, "Vacances à planifier", "Au plus 36 h peuvent être reportées au 31 mars (23.13).", "vac");
      } catch { /* horaire pas encore chargé */ }
    }
    return res.sort((a, b) => a.j - b.j);
  }
  // Notification de l'appareil (si permise), au plus une fois par semaine pour chaque banque
  async function notifierRappelsConges(rappels) {
    if (!rappels.length || !("Notification" in window) || Notification.permission !== "granted" || !("serviceWorker" in navigator)) return;
    for (const r of rappels) {
      const cle = `pm-rappel-${r.cle}`;
      let dernier = null; try { dernier = localStorage.getItem(cle); } catch { /* facultatif */ }
      if (dernier && jourUTC(aujourdhuiISO()) - jourUTC(dernier) < 7) continue;
      try {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(r.titre, { body: r.detail, tag: cle, icon: "assets/icone-192.png", badge: "assets/icone-192.png", data: { url: "#horaire" } });
        localStorage.setItem(cle, aujourdhuiISO());
      } catch { /* notification indisponible */ }
    }
  }
  // Mes échéances (requalification, RCR, permis…) : événements « échéance » d'une journée, avec rappel
  const mesEcheances = () => (cal.evs || []).filter((e) => e.calendrier === "echeance").map((e) => ({ ...e, iso: isoLoc(new Date(e.debut)) })).sort((a, b) => a.iso.localeCompare(b.iso));
  function rendreMesEcheances() {
    const auj = aujourdhuiISO();
    const l = mesEcheances();
    $("#mc-ech-liste").innerHTML = l.length ? l.map((e) => {
      const j = jourUTC(e.iso) - jourUTC(auj);
      const r = RAPPELS.find((x) => x[0] === String(e.rappel_min));
      return `<li class="${j < 0 ? "passee" : j <= 30 ? "proche" : ""}"><span><b>${esc(e.titre)}</b><small>${esc(dateCourte(e.iso, true))} · ${j < 0 ? "passée" : j === 0 ? "aujourd'hui" : `dans ${j} jour${j > 1 ? "s" : ""}`}${r ? ` · rappel ${esc((r[1] || "").toLowerCase())}` : ""}</small></span><button type="button" class="btn-icone" data-ech-suppr="${esc(e.id)}" aria-label="Retirer ${esc(e.titre)}">✕</button></li>`;
    }).join("") : `<li class="vide">Aucune échéance pour l'instant.</li>`;
  }
  $("#mc-ech-type").addEventListener("change", () => { if (!$("#mc-ech-type").value) $("#mc-ech-titre").focus(); });
  $("#mc-ech-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const type = $("#mc-ech-type").value, prec = $("#mc-ech-titre").value.trim(), iso = $("#mc-ech-date").value;
    const titre = [type, prec].filter(Boolean).join(" · ");
    if (!titre) return toast("Choisissez l'échéance ou écrivez une précision.");
    if (!iso) return toast("Choisissez la date limite.");
    const debut = minuit(iso), fin = new Date(debut.getTime() + MS_JOUR);
    const { data, error } = await sb.from("evenements").insert({ titre: titre.slice(0, 120), journee: true, calendrier: "echeance", repetition: "aucune", debut: debut.toISOString(), fin: fin.toISOString(), rappel_min: Number($("#mc-ech-rappel").value), modifie_le: new Date().toISOString() }).select().single();
    if (error) return toast(traduireErreur(error));
    cal.evs.push(data);
    $("#mc-ech-titre").value = ""; $("#mc-ech-date").value = "";
    rendreMesEcheances(); rendreEcheances();
    toast("Échéance ajoutée, avec rappel.");
    if (!(await verifierAbonnementSilencieux())) setTimeout(() => toast("Activez les notifications dans Réglages pour recevoir le rappel"), 2600);
  });
  $("#mc-ech-liste").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ech-suppr]"); if (!b) return;
    if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Retirer ?"; b.classList.add("arme"); setTimeout(() => { if (b.isConnected) { delete b.dataset.arme; b.textContent = "✕"; b.classList.remove("arme"); } }, 3000); return; }
    const { error } = await sb.from("evenements").delete().eq("id", b.dataset.echSuppr);
    if (error) return toast(traduireErreur(error));
    cal.evs = cal.evs.filter((x) => x.id !== b.dataset.echSuppr);
    rendreMesEcheances(); rendreEcheances();
  });
  function rendreEcheances() {
    const sec = $("#ac-echeances");
    // Mes échéances des 60 prochains jours, pour tous les membres
    const auj = aujourdhuiISO();
    const perso = mesEcheances().map((e) => ({ titre: e.titre, detail: "Mon échéance.", limite: e.iso, j: jourUTC(e.iso) - jourUTC(auj) })).filter((e) => e.j >= 0 && e.j <= 60);
    const l = (estSQ() ? echeancesSQ() : []).concat(perso).sort((a, b) => a.j - b.j);
    sec.hidden = !l.length;
    if (estSQ()) notifierRappelsConges(l.filter((e) => e.cle));
    $("#ac-echeances-liste").innerHTML = l.map((e) => `<li class="${e.urgent || e.j <= 10 ? "urgent" : ""}"><span class="ech-j"><b>${e.j <= 0 ? "Auj." : e.j}</b>${e.j > 0 ? `<small>jour${e.j > 1 ? "s" : ""}</small>` : ""}</span><span><b>${esc(e.titre)}</b><small>${esc(e.detail)} Date limite : ${esc(dateCourte(e.limite, true))}.</small></span></li>`).join("");
  }

  // Position du soleil : lever, coucher et crépuscule civil, calculés sur l'appareil (formules astronomiques usuelles)
  function heuresSoleil(date, lat, lon) {
    const rad = Math.PI / 180, J1970 = 2440588, J2000 = 2451545, J0 = 0.0009, e = rad * 23.4397, jour = 864e5;
    const midi = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    const d = midi.valueOf() / jour - 0.5 + J1970 - J2000;
    const lw = rad * -lon, phi = rad * lat;
    const n = Math.round(d - J0 - lw / (2 * Math.PI));
    const approx = (ht) => J0 + (ht + lw) / (2 * Math.PI) + n;
    const ds = approx(0);
    const M = rad * (357.5291 + 0.98560028 * ds);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + Math.PI;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const transit = (a) => J2000 + a + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    const Jmidi = transit(ds);
    const enDate = (j) => new Date((j + 0.5 - J1970) * jour);
    const paire = (h) => {
      const c = (Math.sin(h * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
      if (c < -1 || c > 1) return [null, null]; // soleil de minuit ou nuit polaire
      const Jcouche = transit(approx(Math.acos(c)));
      return [enDate(Jmidi - (Jcouche - Jmidi)), enDate(Jcouche)];
    };
    const [lever, coucher] = paire(-0.833), [aube, crepuscule] = paire(-6);
    return { lever, coucher, aube, crepuscule, midi: enDate(Jmidi) };
  }

  // Soleil (calculé ici) et météo d'Environnement et Changement climatique Canada (licence d'utilisation finale des serveurs de données d'ECCC, usage commercial permis),
  // position arrondie à environ 10 km, seulement quand on touche « Ma position ». On prend la ville de prévision d'ECCC la plus proche.
  const valECCC = (o) => { const v = o && o.value; const x = v && typeof v === "object" ? v.fr ?? v.en : v; return x === "" || x == null ? null : x; };
  const nbECCC = (o) => { const x = valECCC(o); const n = typeof x === "number" ? x : parseFloat(String(x ?? "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
  const ciel = { pos: undefined, meteo: null, quand: null };
  const hFr = (d) => (d ? d.toLocaleTimeString("fr-CA", { hour: "2-digit", minute: "2-digit" }) : "—");
  function rendreCiel() {
    if (ciel.pos === undefined) ciel.pos = lireLocal("pm-ciel-pos", null); // dernière position arrondie, gardée sur l'appareil
    if (!ciel.pos) return;
    const s = heuresSoleil(new Date(), ciel.pos.lat, ciel.pos.lon);
    const maintenant = new Date();
    const jourOk = s.lever && s.coucher;
    const etatJour = !jourOk ? "" : maintenant < s.aube || maintenant > s.crepuscule ? "Nuit" : maintenant < s.lever || maintenant > s.coucher ? "Crépuscule (lumière civile)" : "Jour";
    const m = ciel.meteo;
    const vis = m && m.visibilite != null ? ` · visibilité ${m.visibilite >= 10 ? "10 km et plus" : String(m.visibilite).replace(".", ",") + " km"}` : "";
    $("#ac-ciel-contenu").innerHTML = `
      <div class="ciel-grille">
        <div><small>Lever</small><b>${hFr(s.lever)}</b></div><div><small>Coucher</small><b>${hFr(s.coucher)}</b></div>
        <div><small>Aube civile</small><b>${hFr(s.aube)}</b></div><div><small>Fin du crépuscule</small><b>${hFr(s.crepuscule)}</b></div>
      </div>
      ${etatJour ? `<p class="ciel-etat">En ce moment : <b>${etatJour}</b></p>` : ""}
      ${m ? `<div class="ciel-meteo"><b>${m.temp != null ? Math.round(m.temp) + " °C" : "—"}</b><span>${esc(m.cond || "Conditions actuelles")}${m.ressentie != null ? ` · ${m.ressentieNom} ${Math.round(m.ressentie)}` : ""}<br>Vent ${m.vent != null ? Math.round(m.vent) + " km/h" : "—"}${m.dir ? " " + esc(m.dir) : ""}${m.rafales ? `, rafales ${Math.round(m.rafales)}` : ""}${vis}${m.humidite != null ? ` · humidité ${Math.round(m.humidite)} %` : ""}</span></div>
      <p class="aide">${esc(m.ville)}${m.station && m.station !== m.ville ? ` (station ${esc(m.station)})` : ""}${m.heure ? ` · observé à ${hFr(m.heure)}` : ""}</p>` : ""}
      <div class="ciel-actions"><button type="button" class="btn-secondaire petit" id="ac-ciel-copier">Copier pour mon rapport</button>${m ? `<small>Source des données : <a href="https://meteo.gc.ca/" target="_blank" rel="noopener">Environnement et Changement climatique Canada</a> · position arrondie à environ 10 km</small>` : `<small>Soleil calculé sur l'appareil.</small>`}</div>`;
    $("#ac-ciel-copier").addEventListener("click", async () => {
      const d = new Date();
      const t = `Le ${d.toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })} à ${hFr(d)} : lever du soleil ${hFr(s.lever)}, coucher ${hFr(s.coucher)}, fin du crépuscule civil ${hFr(s.crepuscule)}${etatJour ? ` (${etatJour.toLowerCase()})` : ""}.`
        + (m ? ` Météo : ${m.cond ? m.cond.toLowerCase() + ", " : ""}${m.temp != null ? Math.round(m.temp) + " °C" : "température non disponible"}${m.vent != null ? `, vent ${Math.round(m.vent)} km/h` : ""}${m.visibilite != null ? `, visibilité ${m.visibilite >= 10 ? "10 km et plus" : String(m.visibilite).replace(".", ",") + " km"}` : ""} (source : Environnement et Changement climatique Canada, ${esc(m.ville)}, ${hFr(m.heure || new Date(ciel.quand))}).` : "");
      try { await navigator.clipboard.writeText(t); toast("Copié. Collez-le dans votre rapport."); } catch { toast("Copie impossible sur cet appareil."); }
    });
  }
  async function chargerMeteo() {
    if (!ciel.pos) return;
    const { lat, lon } = ciel.pos;
    try {
      let f = [];
      for (const d of [0.6, 1.5, 3]) { // élargir la zone jusqu'à trouver une ville de prévision d'ECCC
        const bb = [lon - d, lat - d, lon + d, lat + d].map((x) => x.toFixed(2)).join(",");
        const u = `https://api.weather.gc.ca/collections/citypageweather-realtime/items?f=json&lang=fr&limit=50&bbox=${bb}`;
        const r = await fetch(u, { cache: "no-store", referrerPolicy: "no-referrer" });
        if (!r.ok) throw new Error(r.status);
        f = ((await r.json()).features || []).filter((x) => x.properties && x.properties.currentConditions && x.geometry);
        if (f.length) break;
      }
      if (!f.length) throw new Error("aucune ville");
      const dist = (x) => { const [xo, ya] = x.geometry.coordinates; return (ya - lat) ** 2 + ((xo - lon) * Math.cos(lat * Math.PI / 180)) ** 2; };
      f.sort((a, b) => dist(a) - dist(b));
      const p = f[0].properties, c = p.currentConditions;
      const nom = (o) => (o && typeof o === "object" ? o.fr || o.en : o) || "";
      const humidex = nbECCC(c.humidex), refroid = nbECCC(c.windChill), vis = nbECCC(c.visibility);
      const h = valECCC({ value: c.timestamp }) || (c.timestamp && (c.timestamp.fr || c.timestamp.en));
      ciel.meteo = {
        temp: nbECCC(c.temperature), cond: String(valECCC(c.condition) || nom(c.condition) || ""), vent: nbECCC(c.wind && c.wind.speed), rafales: nbECCC(c.wind && c.wind.gust),
        dir: valECCC(c.wind && c.wind.direction) || "", humidite: nbECCC(c.relativeHumidity), visibilite: vis,
        ressentie: refroid ?? humidex, ressentieNom: refroid != null ? "refroidissement éolien" : "humidex",
        ville: nom(p.name), station: c.station ? nom(c.station.value) : "", heure: h ? new Date(h) : null,
      };
      ciel.quand = Date.now();
    } catch { ciel.meteo = null; toast("Météo indisponible pour l'instant. Les heures du soleil restent affichées."); }
    rendreCiel();
  }
  // Position : au toucher de « Ma position », puis automatiquement à chaque ouverture de l'accueil (au plus aux 10 minutes)
  let cielDerniere = 0;
  function localiserCiel(auto = false) {
    if (!navigator.geolocation) { if (!auto) toast("La localisation n'est pas offerte sur cet appareil."); return; }
    if (auto && Date.now() - cielDerniere < 10 * 60e3) return;
    cielDerniere = Date.now();
    $("#ac-ciel-btn").disabled = true;
    navigator.geolocation.getCurrentPosition((p) => {
      $("#ac-ciel-btn").disabled = false;
      // Arrondie à 0,1° (environ 10 km) : c'est tout ce qui est gardé sur l'appareil et envoyé pour la météo
      ciel.pos = { lat: Math.round(p.coords.latitude * 10) / 10, lon: Math.round(p.coords.longitude * 10) / 10 };
      ecrireLocal("pm-ciel-pos", ciel.pos);
      ecrireLocal("pm-ciel-auto", true);
      rendreCiel(); chargerMeteo();
    }, (err) => {
      $("#ac-ciel-btn").disabled = false;
      if (err && err.code === 1) ecrireLocal("pm-ciel-auto", false); // refusée : on ne redemande plus automatiquement
      if (!auto) toast("Position refusée ou introuvable.");
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
  }
  $("#ac-ciel-btn").addEventListener("click", () => localiserCiel(false));
  async function cielAutomatique() {
    let permis = lireLocal("pm-ciel-auto", null);
    try { if (navigator.permissions) { const st = await navigator.permissions.query({ name: "geolocation" }); if (st.state === "granted") permis = true; else if (st.state === "denied") permis = false; else if (permis === null) permis = true; } } catch { /* API absente */ }
    if (permis === null) permis = true; // première fois : on demande la position une seule fois
    if (permis) localiserCiel(true);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && etat.vue === "meteo" && lireLocal("pm-ciel-auto", false)) localiserCiel(true); });

  // Terrain › Météo et 511 (déplacées de l'accueil)
  function initMeteo() {
    demarrer511();
    try { rendreCiel(); } catch (e) { console.warn(e); }
    if (!document.querySelector("#ac-ciel.replie")) cielAutomatique();
  }
  /* Accueil : 4 raccourcis choisis par chaque membre (gardés sur l'appareil) */
  const RACC_ACCUEIL = {
    csr: { t: "Chercher un article", s: "Lois et règlements", i: '<path d="M5 4h10l4 4v12H5zM15 4v4h4M8 12h8M8 16h6"/>' },
    statscsr: { t: "Statistiques CSR", s: "Constats émis et annulés, jour par jour", i: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>' },
    constats: { t: "Historique des constats", s: "Photo du constat, sur l'appareil seulement", i: '<path d="M6 3h9l4 4v14H6zM15 3v4h4M9 11h6M9 15h4"/><circle cx="17.5" cy="17.5" r="3.2"/><path d="M17.5 16v1.5l1 .8"/>', constats: true },
    vitesse: { t: "Vitesses", s: "Amende, points, grand excès", i: '<path d="M12 14l4-4M4 18a9 9 0 1 1 16 0"/>' },
    paie: { t: "Ma paie", s: "Paie, banques, réclamations", i: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5v5M17.5 9.5v5"/>', paie: true },
    position: { t: "Où suis-je ?", s: "Corps de police, code municipal", i: '<path d="M12 21s-7-6.5-7-12a7 7 0 1 1 14 0c0 5.5-7 12-7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/>' },
    carte: { t: "Localiser une borne", s: "Route et kilomètre", i: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14"/>' },
    corps: { t: "Qui couvre ?", s: "SQ, municipal ou autochtone", i: '<path d="M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6z"/>' },
    horaire: { t: "Mon horaire", s: "Quarts et partages", i: '<path d="M3 5h18v16H3zM3 10h18M8 3v4M16 3v4"/>' },
    heures: { t: "Mes heures", s: "Heures travaillées, mois et année", i: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
    groupes: { admin: true, t: "Calendriers de groupe", s: "Rotations de plusieurs policiers et rendez-vous en commun", i: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/><circle cx="8" cy="15" r="1.4"/><circle cx="12" cy="15" r="1.4"/><circle cx="16" cy="15" r="1.4"/>' },
    commun: { t: "Calendrier commun", s: "Voir l'horaire d'un autre policier qui a l'app", i: '<path d="M3 5h18v16H3zM3 10h18M8 3v4M16 3v4"/><circle cx="9" cy="15.5" r="1.6"/><circle cx="15" cy="15.5" r="1.6"/>' },
    partage: { t: "Échanges de quarts", s: "Offrir un quart ou prendre celui d'un collègue", i: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6M17 4.5a3.5 3.5 0 0 1 0 7M19 14c1.7.7 3 2.3 3 5"/>' },
    posteh: { t: "Horaire du poste", s: "Les quarts de mes collègues", i: '<path d="M3 5h18v16H3zM3 10h18M8 3v4M16 3v4M7 14h3M14 14h3M7 17h3"/>', poste: true },
    tsposte: { t: "TS du poste", s: "Temps supplémentaire offert", i: '<path d="M12 3v3M12 13l3-3M5 13a7 7 0 1 0 14 0 7 7 0 0 0-14 0z"/>', poste: true },
    betaposte: { t: "Poste (bêta)", s: "Lecture de l'horaire du poste, PDF", i: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>', admin: true },
    ts: { t: "Temps supp.", s: "Réclamation de TS", i: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>' },
    banques: { t: "Banques", s: "Vacances, maladie et autres banques", i: '<path d="M3 10l9-6 9 6M5 10v9M19 10v9M9 10v9M15 10v9M3 21h18"/>', sq: true },
    retraite: { t: "Retraite", s: "Projection de la rente", i: '<path d="M4 19c4 0 5-4 8-8s5-6 8-6M4 19h16M17 5h3v3"/>', sq: true },
    depenses: { t: "Dépenses", s: "Compte de dépenses", i: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>', sq: true },
    convention: { t: "Contrat de travail", s: "Convention collective", i: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5"/>', conv: true },
    meteo: { t: "Météo et 511", s: "Soleil, météo, entraves", i: '<path d="M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 11a3.5 3.5 0 0 0 1 7z"/>' },
    feuille: { t: "Feuille de poste", s: "L'aide-mémoire du poste", i: '<path d="M9 4H6a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3M9 3h6v3H9zM8.5 11h7M8.5 15h5"/>' },
    messages: { t: "Messages", s: "Collègues et administrateur", i: '<path d="M4 5h16v11H9l-5 4z"/>' },
    forum: { t: "Forum", s: "Votre corps de police", i: '<path d="M4 5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>' },
    idees: { t: "Idées", s: "Proposer et voter", i: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z"/>' },
    entreprises: { t: "Mes rabais", s: "Promotions d'entreprises d'ici pour les policiers", i: '<path d="M3 9l1.5-5h15L21 9M3 9h18M3 9v1a3 3 0 0 0 6 0V9m0 1a3 3 0 0 0 6 0V9m0 1a3 3 0 0 0 6 0V9M5 13v8h14v-8M10 21v-5h4v5"/>' },
    reglages: { t: "Réglages", s: "Apparence, notifications, confidentialité", i: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>' },
    compte: { t: "Mon compte", s: "Profil, photo, mes données", i: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>' },
    comparatif: { t: "Comparer les conventions", s: "Classement des policiers au Canada", i: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>' },
    apropos: { t: "À propos", s: "Version et mises à jour", i: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>' },
    soutien: { t: "Bien-être", s: "Aide gratuite et confidentielle", i: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>' },
  };
  const raccOffert = (k) => { if (k === "feuille" && !FEUILLE_OFFERTE) return false; const r = RACC_ACCUEIL[k]; return !!r && (!r.sq || estSQ()) && (!r.poste || estSQ() || estAdmin()) && (!r.admin || estAdmin()) && (!r.conv || accesConvention()); };
  // Onglet « Fonctionnalités » de l'accueil : tous les outils, regroupés
  const GROUPES_FONCTIONS = [
    ["Pour moi", ["entreprises", "soutien"]],
    ["Terrain", ["csr", "constats", "statscsr", "vitesse", "position", "carte", "corps", "meteo"]],
    ["Horaire et paie", ["horaire", "groupes", "paie", "ts", "depenses", "convention", "comparatif"]],
    ["Mon poste", ["feuille", "forum", "idees"]],
    ["Mon compte et réglages", ["reglages", "compte", "apropos"]],
  ];
  // Nouvelle barre (administrateur) : ce qui n'est plus dans la barre du bas est ici
  const GROUPES_FONCTIONS_NAV2 = [
    ["Horaire", ["groupes", "commun", "heures", "posteh", "tsposte", "betaposte"]],
    ["Paie", ["paie", "banques", "ts", "depenses", "retraite", "convention", "comparatif"]],
    ["Terrain", ["vitesse", "meteo", "corps", "position", "constats", "statscsr"]],
    ["Mon poste", ["feuille", "forum", "idees"]],
    ["Pour moi", ["entreprises", "soutien"]],
    ["Mon compte et réglages", ["reglages", "compte", "apropos"]],
  ];
  /* ---------------- Comparateur des conventions collectives (tous les membres) ---------------- */
  let cmpDonnees = null, cmpFiltre = "tous";
  async function rendreComparatif() {
    const el = $("#cmp-liste");
    if (!cmpDonnees) {
      el.innerHTML = '<li class="vide">Chargement…</li>';
      try { cmpDonnees = await (await fetch("data/comparatif_conventions.json?v=" + encodeURIComponent(versionSite()))).json(); }
      catch { el.innerHTML = '<li class="vide">Comparatif indisponible pour le moment. Réessayez plus tard.</li>'; return; }
    }
    const d = cmpDonnees;
    $("#cmp-date").textContent = new Date(d.verifie_le + "T12:00:00").toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" });
    $("#cmp-venir").textContent = d.a_venir.join(" · ");
    const ajuste = (c) => Math.round(c.sal * Math.pow(1.03, 2026 - c.annee));
    const sals = d.corps.map(ajuste), min = Math.min(...sals), max = Math.max(...sals);
    const rapidite = (m) => m == null ? 50 : Math.max(0, Math.min(100, Math.round(100 - (m - 36) * (100 / 96))));
    const RET = { "25ans": 100, f80: 100, f85: 60, age60: 30 };
    const liste = d.corps.map((c) => {
      const sa = ajuste(c), ns = max > min ? ((sa - min) / (max - min)) * 100 : 50;
      const nr = rapidite(c.mois), np = c.retraite ? RET[c.retraite] : 50;
      return { ...c, sa, ns, nr, np, note: Math.round(0.7 * ns + 0.15 * nr + 0.15 * np) };
    }).sort((a, b) => b.note - a.note || b.sa - a.sa);
    liste.forEach((c, i) => { c.rang = i + 1; });
    const moi = (etat.profil && etat.profil.corps_police || "").toLowerCase();
    const vus = liste.filter((c) => cmpFiltre === "tous" || (cmpFiltre === "QC" ? c.prov === "QC" : c.prov !== "QC"));
    const argent = (n) => n.toLocaleString("fr-CA") + " $";
    el.innerHTML = vus.map((c) => `<li class="cmp-carte${moi && moi === c.nom.toLowerCase() ? " moi" : ""}">
      <details>
        <summary><span class="cmp-rang">${c.rang}</span><span class="cmp-nom"><b>${esc(c.nom)}</b><small>${esc(c.sigle)} · ${esc(c.prov === "CA" ? "Canada" : c.prov)}${moi && moi === c.nom.toLowerCase() ? " · votre corps" : ""}</small></span><span class="cmp-note"><b>${c.note}</b><small>/100</small></span></summary>
        <div class="cmp-corps">
          <div class="cmp-barre" aria-hidden="true"><i style="width:${c.note}%"></i></div>
          <p class="cmp-sal"><b>${argent(c.sa)}</b> en 2026${c.annee !== 2026 ? ` <small>(taux publié de ${c.annee} : ${argent(c.sal)}, ajusté)</small>` : ""}</p>
          <p class="aide">${esc(c.base)}${c.mois ? ` · sommet après ${c.mois % 12 ? c.mois + " mois" : c.mois / 12 + " ans"}` : ""}</p>
          <p class="aide">Salaire ${Math.round(c.ns)}/100 · Rapidité ${c.nr}/100 · Retraite ${c.np}/100</p>
          <div class="cmp-pc"><div><h4>👍 Pour</h4><ul>${c.pour.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
          <div><h4>👎 Contre</h4><ul>${c.contre.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div></div>
          <p class="aide cmp-src">Sources : ${c.sources.map(([t, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`).join(" · ")}</p>
        </div>
      </details></li>`).join("") || '<li class="vide">Aucun corps de police dans ce filtre.</li>';
  }
  $$("[data-cmp]").forEach((b) => b.addEventListener("click", () => {
    cmpFiltre = b.dataset.cmp;
    $$("[data-cmp]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    rendreComparatif();
  }));

  // ⋯ Plus (nouvelle barre, administrateur) : une carte par section; on touche la carte et ses options s'ouvrent
  const ICONES_SECTIONS = {
    Horaire: '<path d="M3 5h18v16H3zM3 10h18M8 3v4M16 3v4"/>',
    Paie: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/>',
    Terrain: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14"/>',
    "Mon poste": '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6M17 4.5a3.5 3.5 0 0 1 0 7M19 14c1.7.7 3 2.3 3 5"/>',
    "Pour moi": '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    "Mon compte et réglages": '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  };
  function rendreFonctionsNav2() {
    const z = $("#ac-fonctions");
    z.innerHTML = GROUPES_FONCTIONS_NAV2.map(([titre, cles]) => {
      const l = cles.filter(raccOffert);
      if (!l.length) return "";
      const apercu = l.map((k) => RACC_ACCUEIL[k].t).join(" · ");
      return `<details class="fn-section">
        <summary><span class="fn-sec-ico"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONES_SECTIONS[titre] || ""}</svg></span>
          <span class="fn-sec-txt"><b>${esc(titre)}</b><small>${esc(apercu)}</small></span><span class="fn-sec-nb">${l.length}</span><span class="fn-sec-chev" aria-hidden="true">›</span></summary>
        <div class="fn-liste">${l.map((k) => { const r = RACC_ACCUEIL[k];
          return `<button class="fn-ligne" data-racc="${k}"><span class="fn-ico"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${r.i}</svg></span><span class="fn-txt"><b>${esc(r.t)}</b><small>${esc(r.s)}</small></span><span class="fn-chev" aria-hidden="true">›</span></button>`; }).join("")}</div>
      </details>`;
    }).join("");
    // une seule section ouverte à la fois
    $$(".fn-section", z).forEach((d) => d.addEventListener("toggle", () => { if (d.open) $$(".fn-section", z).forEach((x) => { if (x !== d) x.open = false; }); }));
    $$("[data-racc]", z).forEach((b) => b.addEventListener("click", () => allerA(b.dataset.racc)));
  }
  function rendreFonctions() {
    if (nav2()) return rendreFonctionsNav2();
    $("#ac-fonctions").innerHTML = GROUPES_FONCTIONS.map(([titre, cles]) => {
      const l = cles.filter(raccOffert);
      if (!l.length) return "";
      // Liste groupée : une ligne par outil (icône, nom, description)
      return `<h3 class="ac-section-titre">${esc(titre)}</h3><div class="fn-liste">${l.map((k) => { const r = RACC_ACCUEIL[k];
        return `<button class="fn-ligne" data-racc="${k}"><span class="fn-ico"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${r.i}</svg></span><span class="fn-txt"><b>${esc(r.t)}</b><small>${esc(r.s)}</small></span><span class="fn-chev" aria-hidden="true">›</span></button>`; }).join("")}</div>`;
    }).join("");
    $$("[data-racc]", $("#ac-fonctions")).forEach((b) => b.addEventListener("click", () => allerA(b.dataset.racc)));
  }
  // Avis « Affichez votre entreprise gratuitement » : une seule fois par personne (par appareil), sur l'accueil
  // Fenêtre « Installez l'app » : pour tous ceux qui utilisent encore le navigateur (pas l'app installée),
  // en attendant les versions App Store et Google Play. « Plus tard » : de retour dans 3 jours.
  function montrerPopInstaller() {
    const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1), android = /Android/.test(ua);
    $("#pop-inst-ios").hidden = !ios; $("#pop-inst-android").hidden = !android; $("#pop-inst-ordi").hidden = ios || android;
    $("#pop-inst-maintenant").hidden = !invitationInstall;
    $("#pop-installer").hidden = false;
  }
  function planifierPopInstaller() {
    if (estInstallee()) return false;
    // Pas une annonce permanente : vue au plus 2 fois (✕ = plus jamais; « Plus tard » = une dernière fois dans 3 jours)
    let vu = ""; try { vu = localStorage.getItem("pm-pop-installer-vu") || ""; } catch { return false; }
    if (vu === "fini" || vu.endsWith("#2")) return false;
    if (vu && Date.now() - new Date(vu.slice(0, 10) + "T12:00").getTime() < 3 * 864e5) return false;
    setTimeout(() => {
      if (document.body.dataset.vue !== "accueil" || !$("#assist-voile").hidden || $(".voile-consent:not([hidden])") || !$("#pop-rabais").hidden) return;
      montrerPopInstaller();
    }, 1200);
    return true;
  }
  const fermerPopInstaller = (definitif) => {
    $("#pop-installer").hidden = true;
    if (apercuPopInstaller) { apercuPopInstaller = false; return; }
    try { const avant = localStorage.getItem("pm-pop-installer-vu") || ""; localStorage.setItem("pm-pop-installer-vu", definitif === true ? "fini" : aujourdhuiISO() + (avant ? "#2" : "#1")); } catch { /* facultatif */ }
  };
  // Aperçu pour l'administrateur (ne change pas ce que les membres verront)
  $("#adm-voir-pop-installer").addEventListener("click", () => { apercuPopInstaller = true; montrerPopInstaller(); });
  let apercuPopInstaller = false;
  $("#pop-inst-fermer").addEventListener("click", () => fermerPopInstaller(true));
  $("#pop-inst-plus-tard").addEventListener("click", () => fermerPopInstaller(false));
  $("#pop-installer").addEventListener("click", (e) => { if (e.target.id === "pop-installer") fermerPopInstaller(false); });
  $("#pop-inst-guide").addEventListener("click", () => { fermerPopInstaller(true); afficherVue("aide"); });
  $("#pop-inst-maintenant").addEventListener("click", async () => {
    if (!invitationInstall) return;
    invitationInstall.prompt(); await invitationInstall.userChoice; invitationInstall = null; fermerPopInstaller(true);
  });
  function planifierPopRabais() {
    let vu = ""; try { vu = localStorage.getItem("pm-pop-rabais-vu") || ""; } catch { return; }
    if (vu) return;
    setTimeout(() => {
      if (document.body.dataset.vue !== "accueil" || !$("#assist-voile").hidden || $(".voile-consent:not([hidden])") || !$("#pop-installer").hidden) return;
      $("#pop-rabais").hidden = false;
    }, 1500);
  }
  const fermerPopRabais = () => { $("#pop-rabais").hidden = true; try { localStorage.setItem("pm-pop-rabais-vu", aujourdhuiISO()); } catch { /* facultatif */ } };
  ["#pop-rabais-fermer", "#pop-rabais-ok"].forEach((s) => $(s).addEventListener("click", fermerPopRabais));
  $$("#pop-rabais a").forEach((x) => x.addEventListener("click", () => setTimeout(fermerPopRabais, 300)));
  $("#pop-rabais").addEventListener("click", (e) => { if (e.target.id === "pop-rabais") fermerPopRabais(); });
  async function initAccueil() {
    majParrainage();
    if (!planifierPopInstaller()) planifierPopRabais(); // une seule fenêtre à la fois
    const p = etat.profil;
    // Fiche de service : grade et nom, corps et poste, date et heure
    const grade = (p.grade || "").trim();
    $("#ac-bonjour").textContent = [grade ? grade.charAt(0).toUpperCase() + grade.slice(1) : "", (p.nom_complet || "").trim()].filter(Boolean).join(" ");
    $("#ac-unite").textContent = [p.corps_police, p.unite].filter(Boolean).join(" · ");
    const majHeure = () => {
      const d = new Date();
      $("#ac-date").textContent = d.toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
      $("#ac-heure").textContent = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    majHeure();
    clearInterval(initAccueil.minuteur);
    initAccueil.minuteur = setInterval(() => { if (etat.vue === "accueil" && document.visibilityState === "visible") majHeure(); }, 20000);
    remplirAvatar($("#ac-avatar"), p);
    rendreFonctions();
    try { rendreEcheances(); } catch (e) { console.warn(e); }
    chargerEvenements().then(() => { try { rendreEcheances(); } catch (e) { console.warn(e); } }).catch(() => {});
    // Quart du jour
    const carte = $("#ac-quart");
    try {
      await chargerMonHoraire();
      chargerPaie().then(rendreEcheances).catch(() => {});
      try { rendreTsAConfirmer(); } catch (e) { console.warn(e); }
      const celQuart = (iso) => {
        const q = quartDu(iso, hr);
        const t = !!heuresJour(q.code, iso, hr);
        return `<span class="pastille-q q q-${esc(q.code || "C")}">${esc(q.code || "–")}</span><b>${esc(q.code ? QUARTS[q.code].nom : "—")}</b>${t ? `<em>${esc(heuresDe(q.code, hr, iso))}</em>` : ""}`;
      };
      if (!hr.config) {
        $("#ac-statut-auj").innerHTML = `<b>Configurer ma rotation</b>`;
        $("#ac-statut-dem").innerHTML = `<em>Votre quart s'affichera ici</em>`;
        // Assistant : s'ouvre tout seul une fois par jour tant que l'horaire n'est pas configuré
        let vu = ""; try { vu = localStorage.getItem("pm-assistant-vu") || ""; } catch { /* facultatif */ }
        if (vu !== aujourdhuiISO() && $("#assist-voile").hidden && !$("#consent-voile, .voile-consent:not([hidden])")) setTimeout(() => { if (!hr.config && document.body.dataset.vue === "accueil") ouvrirAssist(); }, 900);
      } else {
        const a0 = aujourdhuiISO();
        $("#ac-statut-auj").innerHTML = celQuart(a0);
        $("#ac-statut-dem").innerHTML = celQuart(isoDe(jourUTC(a0) + 1));
      }
      if (!hr.config) {
        carte.innerHTML = `<span class="pastille-q q q-C">?</span><span><small>Mon horaire</small><strong>Configurer ma rotation</strong><em>Votre quart du jour s'affichera ici</em></span>`;
      } else {
        const auj = aujourdhuiISO(), q = quartDu(auj, hr);
        const demain = quartDu(isoDe(jourUTC(auj) + 1), hr);
        const travail = !!heuresJour(q.code, auj, hr);
        carte.innerHTML = `<span class="pastille-q q q-${esc(q.code || "C")}">${esc(q.code || "–")}</span>
          <span><small>Aujourd'hui</small><strong>${esc(q.code ? QUARTS[q.code].nom : "—")}${travail ? ` <span class="heures">${esc(heuresDe(q.code, hr, auj))}</span>` : ""}</strong>
          <em>Demain : ${esc(demain.code ? QUARTS[demain.code].nom : "—")}${q.note ? " · " + esc(q.note) : ""}</em></span>`;
      }
    } catch { carte.innerHTML = `<span class="pastille-q q q-C">–</span><span><small>Mon horaire</small><strong>Ouvrir l'horaire</strong></span>`; }
    compterMessages();
    afficherAnnonces();
    majBlocPosition().catch((e) => console.warn(e));
    // Demandes en attente (admin)
    const ad = $("#ac-admin");
    if (p.role === "admin") {
      const { count } = await sb.from("profiles").select("id", { count: "exact", head: true }).eq("statut", "en_attente");
      ad.hidden = false;
      ad.innerHTML = count
        ? `<b>${count}</b><span>demande${count > 1 ? "s" : ""} d'accès en attente</span><i>Voir ›</i>`
        : `<b class="zero">0</b><span>Aucune demande en attente</span><i>Admin ›</i>`;
      ad.classList.toggle("urgent", !!count);
    }
  }

  /* ---------------- Accueil : mini-carte « Ma position » (sur demande, puis à chaque ouverture) ---------------- */
  const miniPos = { carte: null, marqueur: null, dernier: 0, lat: null, lon: null };
  const lireMiniPos = () => { try { return localStorage.getItem("pm-minicarte"); } catch { return null; } };
  const miniPosActive = () => lireMiniPos() === "1";
  // Dans l'app iPhone ou Android : la localisation est autorisée une seule fois au premier lancement;
  // si elle l'est, la mini-carte s'affiche d'elle-même (sauf si le membre l'a masquée).
  async function autorisationNative() {
    try {
      if (window.pmPositionNative) return (await window.pmPositionNative.etat()) === "autorise";
      if (window.pmAndroid && typeof window.pmAndroid.positionAutorisee === "function") return !!window.pmAndroid.positionAutorisee();
    } catch { /* facultatif */ }
    return false;
  }
  async function majBlocPosition() {
    if (lireMiniPos() === null && await autorisationNative()) { try { localStorage.setItem("pm-minicarte", "1"); } catch { /* facultatif */ } }
    const bloc = $("#ac-bloc-position");
    // Comme la carte, réservé aux membres dont le courriel est confirmé
    bloc.hidden = !(etat.profil && etat.profil.statut === "approuve" && courrielVerifie() && navigator.geolocation);
    if (bloc.hidden) return;
    const actif = miniPosActive();
    $("#ac-pos-invite").hidden = actif;
    $("#ac-pos-vue").hidden = !actif;
    $("#ac-pos-masquer").hidden = !actif;
    if (actif && Date.now() - miniPos.dernier > 120000) localiserMini();
  }
  function localiserMini() {
    miniPos.dernier = Date.now();
    $("#ac-pos-info").innerHTML = `<small>Recherche de votre position…</small>`;
    navigator.geolocation.getCurrentPosition(async (p) => {
      const lat = p.coords.latitude, lon = p.coords.longitude;
      miniPos.lat = lat; miniPos.lon = lon;
      try {
        await chargerLeaflet();
        if (!miniPos.carte) {
          miniPos.carte = L.map($("#ac-minicarte"), { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false, boxZoom: false, keyboard: false });
          if (!L.apple) L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, className: "tuiles-plan" }).addTo(miniPos.carte);
          if (miniPos.carte.map) { try { miniPos.carte.map.showsZoomControl = false; miniPos.carte.map.isScrollEnabled = false; miniPos.carte.map.isZoomEnabled = false; } catch { /* facultatif */ } }
        }
        miniPos.carte.setView([lat, lon], 13);
        if (miniPos.marqueur) miniPos.carte.removeLayer(miniPos.marqueur);
        miniPos.marqueur = L.marker([lat, lon], { interactive: false, icon: L.divIcon({ className: "icone-moi", html: "", iconSize: [18, 18] }) }).addTo(miniPos.carte);
        setTimeout(() => miniPos.carte.invalidateSize && miniPos.carte.invalidateSize(), 60);
      } catch (e) { console.warn("mini-carte", e); }
      try {
        const r = await identifier(lat, lon);
        const lieu = (r.muni && r.muni.nom) || (r.municipalite && r.municipalite.nom) || "Lieu hors municipalité";
        // Emplacement : sur une route numérotée, la route, le kilomètre et la direction; sinon, l'adresse civique
        let emplacement = "";
        if (r.borne && (r.autoroutier || r.borne.d <= 400)) {
          const rep = await charger("reperes.json");
          const [no, km, dir] = r.borne.r;
          const nr = nomRoute(no, rep);
          const kmE = r.borne.kmEstime != null ? r.borne.kmEstime : km;
          emplacement = `${nr.court} · km ${(Math.round(kmE * 10) / 10).toLocaleString("fr-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}${dir ? " · direction " + dirNom(dir) : ""}`;
        }
        const mrc = r.muni ? [r.muni.mrc, r.muni.region].filter(Boolean).join(" · ") : "";
        const corps = r.corps ? `<span class="etiquette-corps" style="--c:${r.corps.couleur}">${esc(r.corps.nom)}</span>`
          : r.sq ? `<span class="etiquette-corps" style="--c:var(--sq)">Sûreté du Québec</span><small>${esc(r.sq.NOM_UNIT)}</small>` : `<small>Corps de police : hors des territoires connus</small>`;
        $("#ac-pos-info").innerHTML = `${emplacement ? `<span class="ac-pos-adr route">${esc(emplacement)}</span>` : `<span class="ac-pos-adr" id="ac-pos-adr"></span>`}<b>${esc(lieu)}</b>${mrc ? `<small>${esc(mrc)}</small>` : ""}<span class="ac-pos-corps">${corps}</span>${r.autoroutier ? `<small>Autoroute : ${esc(r.autoroutier.NOM_UNIT)}</small>` : ""}<i>Ouvrir la carte ›</i>`;
        if (!emplacement) adresseCivique(lat, lon).then((adr) => { const z = $("#ac-pos-adr"); if (z && adr && miniPos.lat === lat) z.textContent = adr; }).catch(() => {});
      } catch { $("#ac-pos-info").innerHTML = `<b>Position trouvée</b><i>Ouvrir la carte ›</i>`; }
    }, () => {
      $("#ac-pos-info").innerHTML = `<b>Position introuvable</b><small>${/PoliceManagement(App|Android)/.test(navigator.userAgent) ? "Autorisez la localisation dans les Réglages du téléphone › Police Management, puis touchez ici." : "Autorisez la localisation pour ce site, puis touchez ici."}</small>`;
      miniPos.dernier = 0;
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
  }
  // Adresse civique de la position : géocodage inversé d'Apple Plans (ou OpenStreetMap si la carte Apple n'est pas offerte)
  // Adresse civique complète (avec code postal) d'un point : géocodage inversé d'Apple Plans, ou OpenStreetMap en secours.
  // Retourne { rue, ville, province, cp, complet, court }.
  async function adresseComplete(lat, lon) {
    const fmt = (rue, ville, prov, cp) => {
      const p = (prov || "").replace(/^QC$|^Quebec$/i, "Québec");
      const cpf = (cp || "").toUpperCase().replace(/^([A-Z]\d[A-Z])\s*(\d[A-Z]\d)$/, "$1 $2");
      return { rue, ville, province: p, cp: cpf, court: [rue, ville].filter(Boolean).join(", "),
        complet: [rue, [ville, p ? `(${p})` : ""].filter(Boolean).join(" "), cpf].filter(Boolean).join(", ") };
    };
    if (window.mapkit && window.L && L.apple) {
      try {
        if (!window.mapkit.Geocoder && typeof window.mapkit.load === "function") await window.mapkit.load(["services"]);
        if (window.mapkit.Geocoder) {
          const res = await new Promise((ok, ko) => new window.mapkit.Geocoder({ language: "fr-CA" })
            .reverseLookup(new window.mapkit.Coordinate(lat, lon), (err, data) => (err ? ko(err) : ok(data)), { language: "fr-CA" }));
          const p = res && res.results && res.results[0];
          if (p) return fmt(p.fullThoroughfare || [p.subThoroughfare, p.thoroughfare].filter(Boolean).join(" "), p.locality || p.subLocality, p.administrativeAreaCode || p.administrativeArea, p.postCode);
        }
      } catch (e) { console.info("Géocodage Apple :", e && e.message); }
    }
    const rep = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=fr&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`);
    if (!rep.ok) return null;
    const d = await rep.json();
    const a = d.address || {};
    return fmt([a.house_number, a.road].filter(Boolean).join(" "), a.city || a.town || a.village || a.municipality, a.state, a.postcode);
  }
  async function adresseCivique(lat, lon) { const a = await adresseComplete(lat, lon); return a ? a.court : ""; }

  $("#ac-pos-activer").addEventListener("click", () => {
    try { localStorage.setItem("pm-minicarte", "1"); } catch { /* facultatif */ }
    miniPos.dernier = 0; majBlocPosition();
  });
  $("#ac-pos-masquer").addEventListener("click", () => {
    try { localStorage.setItem("pm-minicarte", "0"); } catch { /* facultatif */ } // choix du membre : ne plus l'afficher d'elle-même
    majBlocPosition();
  });
  $("#ac-pos-vue").addEventListener("click", () => {
    if (miniPos.lat == null) { localiserMini(); return; }
    afficherVue("carte");
    const placer = () => (etat.placer ? etat.placer(miniPos.lat, miniPos.lon, "Ma position", 14) : setTimeout(placer, 200));
    setTimeout(placer, 300);
  });

  function allerA(cible) {
    const ongletHoraire = { heures: "stats", posteh: "poste", tsposte: "ts", betaposte: "beta" }[cible];
    if (ongletHoraire) { stats.contexte = "horaire"; $("#vue-horaire").classList.remove("ctx-paie"); afficherVue("horaire"); const b = $(`[data-hr-vue='${ongletHoraire}']`); if (b) b.click(); majOngletCourant(); return; }
    if (cible === "commun") { stats.contexte = "horaire"; $("#vue-horaire").classList.remove("ctx-paie"); hr.vue = null; hr.onglet = "commun"; afficherVue("horaire"); rendreHoraire(); majOngletCourant(); return; }
    if (cible === "partage") { stats.contexte = "horaire"; $("#vue-horaire").classList.remove("ctx-paie"); hr.onglet = "partage"; afficherVue("horaire"); rendreHoraire(); majOngletCourant(); return; }
    if (cible === "vitesse") { afficherVue("csr"); ongletLois("vitesse"); majOngletCourant(); return; }
    if (cible === "constats") { afficherVue("constats"); return; }
    if (cible === "statscsr") { afficherVue("statscsr"); return; }
    if (cible === "position") { afficherVue("carte"); setTimeout(() => $("#btn-position").click(), 300); return; }
    if (cible === "paie" || MODES_PAIE.includes(cible)) { ouvrirPaie(cible === "paie" ? (estSQ() ? "paie" : "ts") : cible); return; }
    afficherVue(cible);
    const champ = { csr: "#csr-q", carte: "#adresse-q", corps: "#corps-q" }[cible];
    if (champ) setTimeout(() => $(champ).focus(), 150);
  }
  $$("[data-aller]").forEach((b) => b.addEventListener("click", () => (b.dataset.aller === "horaire" && !hr.config && b.closest("#vue-accueil")) ? ouvrirAssist() : allerA(b.dataset.aller)));

  async function initHoraire() {
    if (!hr.chargé) {
      const { data, error } = await sb.from("horaires").select("config, exceptions, conjoint").eq("user_id", etat.profil.id).maybeSingle();
      if (error) return toast(traduireErreur(error));
      chargerDonneesHoraire(data);
    }
    await chargerEvenements();
    rendreHoraire();
    chargerPartages();
    chargerEchanges();
    integrerTsRetenus();
    if (estSQ() || estAdmin()) chargerPoste(true).catch(() => {});
  }

  /* Partage de l'horaire */
  // Partage de l'horaire avec des collègues : retiré le 10 décembre 2026 (personne ne l'utilisait)
  async function chargerPartages() {
    hr.partages = []; hr.poste = [];
    chargerCommuns();
  }
  /* ---------------- Calendriers de groupe : rotations de plusieurs policiers + rendez-vous partagés ---------------- */
  const CG_COULEURS = ["#5B8CFF", "#FF5C8A", "#2FD6A3", "#FFB020", "#A66BFF", "#20C6F0", "#FF7A45", "#9BE15D", "#F25CD3", "#FFD84D"];
  const CG_TYPES = { J: ["#FFB020", "Jour"], S: ["#4C8DFF", "Soir"], N: ["#8B6CFF", "Nuit"], X: ["#FF4D5E", "Temps supp."], V: ["#2FD6A3", "Vacances"], C: ["#7C8AA5", "Congé"], F: ["#20C6F0", "Formation"], T: ["#FF7A45", "Cour"], H: ["#F25CD3", "Férié"], B: ["#7C8AA5", "Banque"], D: ["#7C8AA5", "Congé D"] };
  const CG_LIBRE = new Set(["C", "V", "H", "B", "D", ""]);
  const cg = { liste: [], ouvert: null, data: null, mois: null, caches: new Set(), jour: null, rdvEdite: null, rdvCouleur: 0 };
  const initCg = (n) => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase();
  const hCourt = (h) => (h ? hMin(h) : "");
  async function initGroupes() {
    if (cg.ouvert) return ouvrirGroupe(cg.ouvert, true);
    $("#cg-liste-vue").hidden = false; $("#cg-cal-vue").hidden = true;
    $("#cg-creer").hidden = !estAdmin(); // à l'essai : seul l'administrateur crée; les invités peuvent rejoindre
    const { data, error } = await sb.rpc("cg_liste");
    if (error) return toast(traduireErreur(error));
    cg.liste = data || [];
    const inv = cg.liste.filter((x) => x.statut === "invite"), mes = cg.liste.filter((x) => x.statut === "membre");
    $("#cg-invitations").innerHTML = inv.map((x) => `<div class="cg-invit"><div><b>${esc(x.nom)}</b><small>${esc(x.invite_par || "Un policier")} vous invite · ${x.membres} membre${x.membres > 1 ? "s" : ""}</small></div>
      <span class="fc-ligne"><button type="button" class="cg-btn-neon petit" data-cg-oui="${x.id}">Rejoindre</button><button type="button" class="btn-secondaire petit" data-cg-non="${x.id}">Refuser</button></span></div>`).join("");
    $("#cg-liste").innerHTML = mes.length ? mes.map((x, k) => `<button type="button" class="cg-carte" data-cg-ouvrir="${x.id}" style="--a:${CG_COULEURS[k % 10]}">
        <span class="cg-carte-nom">${esc(x.nom)}</span>
        <span class="cg-pile">${(x.noms || []).map((n, i) => `<i style="--c:${CG_COULEURS[i % 10]}">${esc(initCg(n))}</i>`).join("")}</span>
        <small>${x.membres} membre${x.membres > 1 ? "s" : ""}${x.role === "proprio" ? " · créé par vous" : ""}</small><span class="cg-chev">›</span></button>`).join("")
      : `<div class="cg-vide"><b>Aucun calendrier de groupe</b><small>Créez-en un, nommez-le, puis invitez vos collègues, votre conjoint·e policier ou votre relève.</small></div>`;
  }
  async function ouvrirGroupe(id, garder) {
    cg.ouvert = id;
    if (!garder || !cg.mois) cg.mois = aujourdhuiISO().slice(0, 7) + "-01";
    $("#cg-liste-vue").hidden = true; $("#cg-cal-vue").hidden = false;
    await chargerGroupe();
  }
  async function chargerGroupe() {
    const d0 = isoPlus(cg.mois, -7), fin = isoPlus(isoPlus(cg.mois, 32).slice(0, 7) + "-01", 7);
    const { data, error } = await sb.rpc("cg_detail", { p_cal: cg.ouvert, p_debut: d0, p_fin: fin });
    if (error) { toast(traduireErreur(error)); cg.ouvert = null; return initGroupes(); }
    cg.data = data;
    rendreGroupe();
  }
  // ce que fait un membre ce jour-là : code, libellé, heures, TS
  function journeeMembre(m, iso) {
    const src = { config: m.horaire && m.horaire.config, exceptions: (m.horaire && m.horaire.exceptions) || {} };
    if (!src.config) return { code: "", nom: "Rotation non configurée", h: null, tsps: [] };
    const q = quartDu(iso, src), code = q.code || "";
    const h = ["J", "S", "N", "X", "F", "T"].includes(code) ? heuresJour(code, iso, src) : null;
    return { code, nom: (CG_TYPES[code] || [null, QUARTS[code] ? QUARTS[code].nom : code])[1], h, tsps: q.tsps || [] };
  }
  function rendreGroupe() {
    const d = cg.data; if (!d) return;
    const membres = d.membres.map((m, i) => ({ ...m, c: CG_COULEURS[(m.couleur ?? i) % 10] }));
    cg.membres = membres;
    const proprio = d.moi && d.moi.role === "proprio";
    $("#cg-hero").innerHTML = `<button type="button" class="cg-retour" id="cg-retour" aria-label="Mes calendriers">‹</button>
      <div class="cg-hero-txt"><small>Calendrier de groupe</small><h2 id="cg-nom">${esc(d.nom)}</h2></div>
      <button type="button" class="cg-rond" id="cg-renommer" aria-label="Renommer">✎</button>
      <span class="cg-pile grand">${membres.slice(0, 5).map((m) => `<i style="--c:${m.c}">${esc(initCg(m.nom))}</i>`).join("")}${membres.length > 5 ? `<i class="plus">+${membres.length - 5}</i>` : ""}</span>`;
    // en service maintenant
    const auj = aujourdhuiISO(), maint = new Date(), mins = maint.getHours() * 60 + maint.getMinutes();
    const enService = membres.map((m) => ({ m, j: journeeMembre(m, auj) })).filter(({ j }) => {
      if (!j.h) return false; const [a, b] = j.h.map((t) => +t.slice(0, 2) * 60 + +t.slice(3)); return b > a ? mins >= a && mins < b : mins >= a || mins < b;
    });
    $("#cg-maintenant").innerHTML = `<span class="cg-pouls"></span><span>${enService.length ? `<b>En service maintenant :</b> ${enService.map(({ m, j }) => `<i style="--c:${m.c}">${esc(m.nom.split(" ")[0])}</i> ${esc(j.nom.toLowerCase())}${j.h ? ` jusqu'à ${esc(hCourt(j.h[1]))}` : ""}`).join(" · ")}` : "<b>Personne n'est en service en ce moment.</b>"}</span>`;
    $("#cg-legende").innerHTML = membres.map((m) => `<button type="button" class="cg-membre${cg.caches.has(m.id) ? " eteint" : ""}" data-cg-cacher="${m.id}" style="--c:${m.c}" aria-pressed="${!cg.caches.has(m.id)}"><i>${esc(initCg(m.nom))}</i>${esc(m.nom.split(" ")[0])}</button>`).join("")
      + (d.invites.length ? `<span class="cg-attente">${d.invites.length} invitation${d.invites.length > 1 ? "s" : ""} en attente</span>` : "");
    // grille du mois
    const m0 = new Date(cg.mois + "T12:00");
    $("#cg-mois").textContent = m0.toLocaleDateString("fr-CA", { month: "long", year: "numeric" }).replace(/^./, (c) => c.toUpperCase());
    const premier = isoPlus(cg.mois, -((m0.getDay() + 6) % 7)), visibles = membres.filter((m) => !cg.caches.has(m.id));
    let html = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"].map((j) => `<div class="cg-jsem">${j}</div>`).join("");
    for (let k = 0; k < 42; k++) {
      const iso = isoPlus(premier, k), dans = iso.slice(0, 7) === cg.mois.slice(0, 7);
      if (k >= 35 && !dans) break;
      const jours = visibles.map((m) => ({ m, j: journeeMembre(m, iso) }));
      const tousLibres = jours.length > 1 && jours.every(({ j }) => CG_LIBRE.has(j.code) && !j.tsps.length) && jours.some(({ j }) => j.code);
      const rdv = d.evenements.filter((e) => e.jour === iso);
      html += `<button type="button" class="cg-case${dans ? "" : " hors"}${iso === auj ? " auj" : ""}${tousLibres ? " libres" : ""}" data-cg-jour="${iso}">
        <span class="cg-num">${+iso.slice(8)}</span>${tousLibres ? `<span class="cg-libres">✦</span>` : ""}
        <span class="cg-pastilles">${jours.map(({ m, j }) => { const t = CG_TYPES[j.code]; return `<i class="cg-q${CG_LIBRE.has(j.code) ? " off" : ""}" style="--c:${m.c};--t:${t ? t[0] : "#7C8AA5"}" title="${esc(m.nom)} : ${esc(j.nom)}">${esc(j.code || "·")}${j.tsps.length ? "<sup>+</sup>" : ""}</i>`; }).join("")}</span>
        ${rdv.slice(0, 2).map((e) => `<span class="cg-ev" style="--e:${CG_COULEURS[e.couleur % 10]}">${e.debut ? `<b>${esc(hCourt(e.debut))}</b> ` : ""}${esc(e.titre)}</span>`).join("")}${rdv.length > 2 ? `<span class="cg-ev plus">+${rdv.length - 2}</span>` : ""}
      </button>`;
    }
    $("#cg-grille").innerHTML = html;
    $("#cg-types").innerHTML = ["J", "S", "N", "X", "V", "C"].map((c) => `<span><i style="--t:${CG_TYPES[c][0]}">${c}</i>${CG_TYPES[c][1]}</span>`).join("") + `<span><i class="libre">✦</i>Tout le monde libre</span>`;
    $("#cg-membres-liste").innerHTML = membres.map((m) => `<li><span class="cg-pile"><i style="--c:${m.c}">${esc(initCg(m.nom))}</i></span><span><b>${esc([m.grade, m.nom].filter(Boolean).join(" "))}</b><small>${esc(m.corps || "")}${m.role === "proprio" ? " · a créé le calendrier" : ""}${m.id === d.moi.id ? " · vous" : ""}</small></span>${proprio && m.id !== d.moi.id ? `<button type="button" class="lien" data-cg-retirer="${m.id}">Retirer</button>` : ""}</li>`).join("")
      + d.invites.map((x) => `<li><span class="cg-pile"><i style="--c:#7C8AA5">?</i></span><span><b>${esc(x.courriel)}</b><small>Invitation en attente</small></span>${proprio ? `<button type="button" class="lien" data-cg-retirer="${x.id}">Annuler</button>` : ""}</li>`).join("");
    $("#cg-supprimer").hidden = !proprio;
    if (!$("#cg-jour-voile").hidden && cg.jour) rendreJourGroupe();
  }
  function rendreJourGroupe() {
    const iso = cg.jour, d = cg.data;
    $("#cg-jour-titre").textContent = new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase());
    const jours = cg.membres.map((m) => ({ m, j: journeeMembre(m, iso) }));
    const libres = jours.filter(({ j }) => CG_LIBRE.has(j.code) && !j.tsps.length && j.code);
    $("#cg-jour-qui").innerHTML = (libres.length === jours.length && jours.length > 1 ? `<div class="cg-tous-libres">✦ Tout le monde est libre ce jour-là</div>` : "")
      + jours.map(({ m, j }) => { const t = CG_TYPES[j.code];
        return `<div class="cg-qui" style="--c:${m.c};--t:${t ? t[0] : "#7C8AA5"}"><i class="cg-av">${esc(initCg(m.nom))}</i><span><b>${esc(m.nom)}</b><small>${esc(j.nom)}${j.h ? ` · ${esc(hCourt(j.h[0]))} – ${esc(hCourt(j.h[1]))}` : ""}${j.tsps.map((x) => ` · + TS ${esc(hCourt(x.debut))} – ${esc(hCourt(x.fin))}`).join("")}</small></span><em>${esc(j.code || "–")}</em></div>`; }).join("");
    const rdv = d.evenements.filter((e) => e.jour === iso);
    $("#cg-jour-rdv").innerHTML = rdv.length ? rdv.map((e) => `<li style="--e:${CG_COULEURS[e.couleur % 10]}"><span><b>${esc(e.titre)}</b><small>${e.debut ? `${esc(hCourt(e.debut))}${e.fin ? ` – ${esc(hCourt(e.fin))}` : ""} · ` : "Toute la journée · "}${e.lieu ? esc(e.lieu) + " · " : ""}par ${esc(e.par)}</small>${e.note ? `<small>${esc(e.note)}</small>` : ""}</span>
      <span class="fc-ligne"><button type="button" class="lien" data-cg-modifier="${e.id}">Modifier</button><button type="button" class="lien danger" data-cg-effacer="${e.id}">Retirer</button></span></li>`).join("") : `<li class="vide-petit">Aucun rendez-vous. Ajoutez-en un : tout le groupe le verra.</li>`;
  }
  function formRdv(e) {
    cg.rdvEdite = e ? e.id : null; cg.rdvCouleur = e ? e.couleur % 10 : 0;
    $("#cg-rdv-titre").value = e ? e.titre : ""; $("#cg-rdv-debut").value = e && e.debut || ""; $("#cg-rdv-fin").value = e && e.fin || "";
    $("#cg-rdv-lieu").value = e && e.lieu || ""; $("#cg-rdv-note").value = e && e.note || "";
    $("#cg-rdv-ok").textContent = e ? "Enregistrer" : "Ajouter"; $("#cg-rdv-annuler").hidden = !e;
    $("#cg-rdv-couleurs").innerHTML = CG_COULEURS.map((c, i) => `<button type="button" role="radio" aria-checked="${i === cg.rdvCouleur}" data-cg-couleur="${i}" style="--e:${c}" aria-label="Couleur ${i + 1}"></button>`).join("");
  }
  function ouvrirJourGroupe(iso) { cg.jour = iso; rendreJourGroupe(); formRdv(null); $("#cg-jour-voile").hidden = false; }
  $("#vue-groupes").addEventListener("click", async (e) => {
    const t = (s) => e.target.closest(s);
    let b;
    if ((b = t("[data-cg-ouvrir]"))) return ouvrirGroupe(b.dataset.cgOuvrir);
    if ((b = t("[data-cg-oui]")) || (b = t("[data-cg-non]"))) {
      const oui = !!b.dataset.cgOui, id = b.dataset.cgOui || b.dataset.cgNon;
      const { error } = await sb.rpc("cg_repondre", { p_cal: id, p_accepter: oui });
      if (error) return toast(traduireErreur(error));
      if (oui) return ouvrirGroupe(id);
      return initGroupes();
    }
    if (t("#cg-retour")) { cg.ouvert = null; cg.data = null; return initGroupes(); }
    if (t("#cg-renommer")) {
      const h = $("#cg-nom"); if (!h || h.isContentEditable) return;
      h.contentEditable = "true"; h.focus(); document.getSelection().selectAllChildren(h);
      const fin = async () => { h.contentEditable = "false"; const nom = h.textContent.trim().slice(0, 60); if (!nom || nom === cg.data.nom) { h.textContent = cg.data.nom; return; }
        const { error } = await sb.rpc("cg_renommer", { p_cal: cg.ouvert, p_nom: nom }); if (error) { h.textContent = cg.data.nom; return toast(traduireErreur(error)); } cg.data.nom = nom; toast("Calendrier renommé"); };
      h.addEventListener("blur", fin, { once: true }); h.addEventListener("keydown", (k) => { if (k.key === "Enter") { k.preventDefault(); h.blur(); } });
      return;
    }
    if ((b = t("[data-cg-cacher]"))) { const id = b.dataset.cgCacher; if (cg.caches.has(id)) cg.caches.delete(id); else cg.caches.add(id); return rendreGroupe(); }
    if (t("#cg-prec") || t("#cg-suiv")) { cg.mois = isoPlus(cg.mois, t("#cg-prec") ? -1 : 32).slice(0, 7) + "-01"; return chargerGroupe(); }
    if (t("#cg-auj")) { cg.mois = aujourdhuiISO().slice(0, 7) + "-01"; return chargerGroupe(); }
    if ((b = t("[data-cg-jour]"))) return ouvrirJourGroupe(b.dataset.cgJour);
    if ((b = t("[data-cg-retirer]"))) {
      const { error } = await sb.rpc("cg_retirer", { p_cal: cg.ouvert, p_user: b.dataset.cgRetirer });
      if (error) return toast(traduireErreur(error)); toast("Retiré du calendrier"); return chargerGroupe();
    }
    if (t("#cg-quitter")) {
      if (!confirm("Quitter ce calendrier ? Vous ne verrez plus les rotations ni les rendez-vous du groupe.")) return;
      const { error } = await sb.rpc("cg_retirer", { p_cal: cg.ouvert, p_user: null });
      if (error) return toast(traduireErreur(error)); cg.ouvert = null; toast("Vous avez quitté le calendrier"); return initGroupes();
    }
    if (t("#cg-supprimer")) {
      if (!confirm(`Supprimer « ${cg.data.nom} » pour tout le monde ? Les rendez-vous seront effacés.`)) return;
      const { error } = await sb.rpc("cg_supprimer", { p_cal: cg.ouvert });
      if (error) return toast(traduireErreur(error)); cg.ouvert = null; toast("Calendrier supprimé"); return initGroupes();
    }
  });
  $("#cg-creer").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nom = $("#cg-creer-nom").value.trim(); if (!nom) { $("#cg-creer-nom").focus(); return toast("Donnez un nom au calendrier"); }
    const { data, error } = await sb.rpc("cg_creer", { p_nom: nom });
    if (error) return toast(traduireErreur(error));
    $("#cg-creer-nom").value = ""; toast("Calendrier créé : invitez maintenant vos collègues"); ouvrirGroupe(data);
    setTimeout(() => { $("#cg-gestion").open = true; }, 400);
  });
  $("#cg-inviter").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const c = $("#cg-inviter-courriel"); if (!c.value.trim() || !c.checkValidity()) { c.focus(); return toast("Entrez le courriel Police Management du policier"); }
    const { error } = await sb.rpc("cg_inviter", { p_cal: cg.ouvert, p_email: c.value.trim() });
    if (error) return toast(traduireErreur(error));
    c.value = ""; toast("Invitation envoyée. Si ce courriel appartient à un policier inscrit, il pourra rejoindre le calendrier."); chargerGroupe();
  });
  $("#cg-jour-fermer").addEventListener("click", () => ($("#cg-jour-voile").hidden = true));
  $("#cg-jour-voile").addEventListener("click", async (e) => {
    if (e.target.id === "cg-jour-voile") { e.target.hidden = true; return; }
    const c = e.target.closest("[data-cg-couleur]"); if (c) { cg.rdvCouleur = +c.dataset.cgCouleur; $$("[data-cg-couleur]").forEach((x) => x.setAttribute("aria-checked", String(x === c))); return; }
    const m = e.target.closest("[data-cg-modifier]"); if (m) { formRdv(cg.data.evenements.find((x) => x.id === m.dataset.cgModifier)); $("#cg-rdv-titre").focus(); return; }
    const x = e.target.closest("[data-cg-effacer]");
    if (x) { const { error } = await sb.rpc("cg_evenement_supprimer", { p_id: x.dataset.cgEffacer }); if (error) return toast(traduireErreur(error)); toast("Rendez-vous retiré"); return chargerGroupe(); }
  });
  $("#cg-rdv-annuler").addEventListener("click", () => formRdv(null));
  $("#cg-rdv-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const titre = $("#cg-rdv-titre").value.trim(); if (!titre) { $("#cg-rdv-titre").focus(); return toast("Donnez un titre au rendez-vous"); }
    const btn = $("#cg-rdv-ok"); btn.disabled = true;
    const { error } = await sb.rpc("cg_evenement_sauver", { p_cal: cg.ouvert, p_id: cg.rdvEdite, p_jour: cg.jour, p_debut: $("#cg-rdv-debut").value, p_fin: $("#cg-rdv-fin").value, p_titre: titre, p_lieu: $("#cg-rdv-lieu").value, p_note: $("#cg-rdv-note").value, p_couleur: cg.rdvCouleur });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    toast(cg.rdvEdite ? "Rendez-vous modifié" : "Rendez-vous ajouté au calendrier du groupe"); formRdv(null); chargerGroupe();
  });
  /* ---------------- Calendrier commun : deux policiers inscrits (même d'un autre corps) voient l'horaire de l'autre ---------------- */
  let cc = [];
  async function chargerCommuns() {
    if (!etat.profil) return;
    const { data, error } = await sb.rpc("cc_liste");
    if (error) return;
    cc = data || [];
    rendreCommuns();
  }
  function rendreCommuns() {
    const recus = cc.filter((x) => x.sens === "recu" && x.statut === "en_attente");
    const lies = cc.filter((x) => x.statut === "accepte");
    const envoyes = cc.filter((x) => x.sens === "envoye" && x.statut === "en_attente");
    const qui = (x) => `<b>${esc(x.nom)}</b>${x.detail ? `<small>${esc(x.detail)}</small>` : ""}`;
    const quiLigne = (x) => `<b>${esc(x.nom)}</b>${x.detail ? ` (${esc(x.detail)})` : ""}`;
    $("#hr-cc-recus").innerHTML = recus.map((x) => `<div class="cc-carte"><span>${quiLigne(x)} vous invite à un calendrier commun.</span>
      <span class="fc-ligne"><button type="button" class="btn-principal petit" data-cc-oui="${x.id}">Accepter</button><button type="button" class="btn-secondaire petit" data-cc-non="${x.id}">Refuser</button></span></div>`).join("");
    $("#hr-cc-liste").innerHTML = (lies.length || envoyes.length) ? [
      ...lies.map((x) => `<li><span class="avec-pastille">${pastille(x.autre, x.nom, "petit")}<span>${qui(x)}</span></span>
        <span class="fc-ligne"><button type="button" class="btn-secondaire petit" data-cc-voir="${x.autre}">Voir</button><button type="button" class="lien" data-cc-retirer="${x.id}">Retirer</button></span></li>`),
      ...envoyes.map((x) => `<li><span><b>${esc(x.nom)}</b><small>Invitation envoyée, en attente</small></span><button type="button" class="lien" data-cc-retirer="${x.id}">Annuler</button></li>`),
    ].join("") : `<li class="vide-petit">Aucun calendrier commun pour le moment.</li>`;
    $("#hr-commun-nb").textContent = recus.length || ""; $("#hr-commun-nb").hidden = !recus.length;
    $("#hr-cc-bandeau").innerHTML = recus.map((x) => `<div><span>📅 ${quiLigne(x)} vous invite à un calendrier commun : vous verriez chacun l'horaire de l'autre.</span></div>
      <span class="fc-ligne"><button type="button" class="btn-principal petit" data-cc-oui="${x.id}">Accepter</button><button type="button" class="btn-secondaire petit" data-cc-non="${x.id}">Refuser</button></span>`).join("");
    const sel = $("#hr-qui");
    sel.innerHTML = `<option value="">Mon horaire</option>` + (lies.length ? `<optgroup label="Calendrier commun">${lies.map((x) => `<option value="${x.autre}">${esc(x.nom)}</option>`).join("")}</optgroup>` : "");
    sel.value = hr.vue && lies.some((x) => x.autre === hr.vue.id) ? hr.vue.id : "";
    if (hr.vue && !lies.some((x) => x.autre === hr.vue.id)) { hr.vue = null; rendreHoraire(); return; }
    hr.quiVisible = lies.length > 0;
    majCommunsVisibles();
    try { hydraterPastilles($("#hr-cc-liste")); } catch { /* facultatif */ }
  }
  function majCommunsVisibles() {
    const cal = etat.vue === "horaire" && hr.onglet === "calendrier" && !hr.vue && hr.cible !== "conjoint" && !$("#vue-horaire").classList.contains("ctx-paie") && !$("#hr-principal").hidden;
    $("#hr-qui-bloc").hidden = !hr.quiVisible || hr.cible === "conjoint" || !(hr.onglet === "calendrier" || hr.vue);
    $("#hr-cc-bandeau").hidden = !cal || !cc.some((x) => x.sens === "recu" && x.statut === "en_attente");
    const gestion = nav2() ? hr.onglet === "commun" : cal;
    $("#hr-commun").hidden = !gestion;
  }
  document.addEventListener("click", async (e) => {
    const oui = e.target.closest("[data-cc-oui]"), non = e.target.closest("[data-cc-non]"), ret = e.target.closest("[data-cc-retirer]"), voir = e.target.closest("[data-cc-voir]");
    if (!oui && !non && !ret && !voir) return;
    if (voir) { hr.onglet = "calendrier"; $("#hr-qui").value = voir.dataset.ccVoir; afficherHoraireDe(voir.dataset.ccVoir); $("#vue-horaire").scrollTo(0, 0); return; }
    const b = oui || non || ret; b.disabled = true;
    const { error } = ret ? await sb.rpc("cc_retirer", { p_id: ret.dataset.ccRetirer }) : await sb.rpc("cc_repondre", { p_id: (oui || non).dataset[oui ? "ccOui" : "ccNon"], p_accepter: !!oui });
    b.disabled = false;
    if (error) return toast(traduireErreur(error));
    toast(oui ? "Calendrier commun accepté : choisissez son nom dans « Afficher »" : non ? "Invitation refusée" : "Calendrier commun retiré");
    await chargerCommuns();
  });
  $("#hr-cc-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const champ = $("#hr-cc-courriel"), courriel = champ.value.trim();
    if (!courriel || !champ.checkValidity()) { champ.focus(); return toast("Entrez le courriel Police Management du policier"); }
    const btn = $("#hr-cc-form button"); btn.disabled = true;
    const { error } = await sb.rpc("cc_inviter", { p_email: courriel });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    champ.value = "";
    toast("Invitation envoyée. Si ce courriel appartient à un policier inscrit, il pourra l'accepter dans son horaire.");
    chargerCommuns();
  });
  async function chargerPartagesRetire() {
    const [{ data, error }, poste] = await Promise.all([sb.rpc("mes_partages_v2"), sb.rpc("collegues_poste")]);
    if (error) return;
    hr.partages = data || [];
    hr.poste = (poste && poste.data) || [];
    const p = etat.profil;
    $("#hr-poste-titre").textContent = p.unite ? `Mon poste · ${p.unite}` : "Mon poste";
    majReglagePartage();
    $("#hr-poste-liste").innerHTML = !p.unite
      ? `<li class="vide-petit">Indiquez votre unité ou votre poste dans Mon compte pour voir les rotations de vos collègues.</li>`
      : hr.poste.length ? hr.poste.map((x) => `
      <li><span class="avec-pastille">${pastille(x.id, x.nom, "petit")}<span><b>${esc(x.nom)}</b><small>${esc(x.grade || "")}${x.a_rotation ? "" : (x.grade ? " · " : "") + "rotation pas encore configurée"}</small></span></span>
      ${x.a_rotation ? `<button class="btn-secondaire petit" data-voir="${x.id}">Voir</button>` : ""}</li>`).join("")
      : `<li class="vide-petit">Aucun autre membre de votre poste n'utilise encore l'app.</li>`;
    const donnes = hr.partages.filter((x) => x.sens === "donne");
    const recus = hr.partages.filter((x) => x.sens === "recu");
    $("#hr-partages-donnes").innerHTML = donnes.length ? donnes.map((x) => `
      <li><span class="avec-pastille">${pastille(x.id, x.nom || x.email, "petit")}<span><b>${esc(x.nom || x.email)}</b><small>${esc([x.grade, x.corps, x.unite].filter(Boolean).join(" · ") || x.email)}</small></span></span>
      <button class="btn-danger petit" data-retirer="${x.id}">Retirer</button></li>`).join("")
      : `<li class="vide-petit">Votre horaire n'est partagé avec personne.</li>`;
    $("#hr-partages-recus").innerHTML = recus.length ? recus.map((x) => `
      <li><span class="avec-pastille">${pastille(x.id, x.nom || x.email, "petit")}<span><b>${esc(x.nom || x.email)}</b><small>${esc([x.grade, x.corps, x.unite].filter(Boolean).join(" · ") || x.email)}</small></span></span>
      <span class="fc-ligne"><button class="btn-secondaire petit" data-voir="${x.id}">Voir</button><button class="lien" data-quitter="${x.id}">Ne plus recevoir</button></span></li>`).join("")
      : `<li class="vide-petit">Personne ne vous a encore partagé son horaire.</li>`;
    const sel = $("#hr-qui");
    const duPoste = hr.poste.filter((x) => x.a_rotation);
    const autres = recus.filter((x) => !duPoste.some((y) => y.id === x.id));
    sel.innerHTML = `<option value="">Mon horaire</option>` +
      (duPoste.length ? `<optgroup label="Mon poste">${duPoste.map((x) => `<option value="${x.id}">${esc(x.nom)}</option>`).join("")}</optgroup>` : "") +
      (autres.length ? `<optgroup label="Partagés avec moi">${autres.map((x) => `<option value="${x.id}">${esc(x.nom || x.email)}</option>`).join("")}</optgroup>` : "");
    sel.value = hr.vue ? hr.vue.id : "";
    hr.quiVisible = !!(duPoste.length || autres.length);
    $("#hr-qui-bloc").hidden = !hr.quiVisible || hr.cible === "conjoint";
    ["#hr-poste-liste", "#hr-partages-donnes", "#hr-partages-recus"].forEach((s) => hydraterPastilles($(s)));
    $$("[data-retirer]").forEach((b) => b.addEventListener("click", () => retirerPartage(etat.profil.id, b.dataset.retirer, "Partage retiré")));
    $$("[data-quitter]").forEach((b) => b.addEventListener("click", () => retirerPartage(b.dataset.quitter, etat.profil.id, "Vous ne recevez plus cet horaire")));
    $$("[data-voir]").forEach((b) => b.addEventListener("click", () => { $("#hr-qui").value = b.dataset.voir; afficherHoraireDe(b.dataset.voir); window.scrollTo(0, 0); $("#vue-horaire").scrollTo(0, 0); }));
  }
  async function retirerPartage(proprietaire, destinataire, message) {
    const { error } = await sb.from("partages_horaire").delete().eq("proprietaire", proprietaire).eq("destinataire", destinataire);
    if (error) return toast(traduireErreur(error));
    if (hr.vue && (hr.vue.id === proprietaire)) { hr.vue = null; rendreHoraire(); }
    toast(message);
    chargerPartages();
  }
  async function afficherHoraireDe(id) {
    if (!id) { hr.vue = null; rendreHoraire(); return; }
    const pers = cc.find((x) => x.autre === id);
    // Calendrier commun : rotation, congés et TS (sans notes; congés personnels affichés « Congé »), filtré par la base de données
    const { data, error } = await sb.rpc("cc_horaire", { p_autre: id });
    if (error) return toast(traduireErreur(error));
    hr.vue = { id, nom: pers ? pers.nom : "Calendrier commun", config: data && data.config && data.config.cycle ? data.config : null, exceptions: (data && data.exceptions) || {} };
    rendreHoraire();
  }
  $("#hr-qui").addEventListener("change", (e) => afficherHoraireDe(e.target.value));
  $("#hr-form-partage").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const champ = $("#hr-partage-courriel");
    const courriel = champ.value.trim();
    if (!courriel || !champ.checkValidity()) { champ.focus(); return toast("Entrez le courriel d'un collègue inscrit à Police Management"); }
    const btn = $("#hr-form-partage button");
    btn.disabled = true;
    const { data, error } = await sb.rpc("partager_horaire", { p_email: courriel });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    champ.value = "";
    toast(`Horaire partagé avec ${data}`);
    chargerPartages();
  });

  /* ---------- Temps supplémentaire à confirmer ----------
     Un TS inscrit d'avance (date et heure de fin à venir) est marqué « à confirmer ». Une fois l'heure de fin passée,
     l'app demande s'il a été fait : Fait (on garde), Pas fait (on l'enlève de l'horaire et de la paie), ou Modifier les heures. */
  const PARTIES_TS = { X: "Journée de temps supplémentaire", tspAvant: "TS avant le quart", tsp: "TS après le quart" };
  function finTS(iso, debut, fin) {
    if (!debut || !fin) return new Date(iso + "T23:59");
    const f = new Date(iso + "T" + fin); if (fin <= debut) f.setDate(f.getDate() + 1); return f;
  }
  // Marque les parties de TS encore à venir (appelé à l'enregistrement d'une journée de mon horaire)
  function marquerTsAVenir(iso, ex) {
    if (!ex) return;
    const maintenant = new Date();
    if (ex.type === "X") { if (finTS(iso, ex.debut, ex.fin) > maintenant) ex.aConfirmer = true; else delete ex.aConfirmer; }
    else delete ex.aConfirmer;
    for (const k of ["tsp", "tspAvant"]) if (ex[k] && ex[k].debut) { if (finTS(iso, ex[k].debut, ex[k].fin) > maintenant) ex[k].aConfirmer = true; else delete ex[k].aConfirmer; }
  }
  function tsAConfirmer() {
    const l = [], maintenant = new Date();
    for (const [iso, ex] of Object.entries(hr.exceptions || {})) {
      if (!ex) continue;
      if (ex.type === "X" && ex.aConfirmer && finTS(iso, ex.debut, ex.fin) <= maintenant) l.push({ iso, partie: "X", debut: ex.debut, fin: ex.fin });
      for (const k of ["tspAvant", "tsp"]) if (ex[k] && ex[k].aConfirmer && finTS(iso, ex[k].debut, ex[k].fin) <= maintenant) l.push({ iso, partie: k, debut: ex[k].debut, fin: ex[k].fin });
    }
    return l.sort((a, b) => a.iso.localeCompare(b.iso));
  }
  // Après un TS (une fois l'heure de fin passée) : « Est-ce que le temps supplémentaire a été alimenté dans le système policier ? »
  // À l'essai pour l'administrateur. « Pas encore » le redemande le lendemain.
  const alimOffert = () => nav2();
  const lirePlusTard = () => { try { return JSON.parse(localStorage.getItem("pm-ts-alim-plus-tard") || "{}"); } catch { return {}; } };
  function tsAAlimenter() {
    if (!alimOffert()) return [];
    const l = [], maintenant = new Date(), depuis = isoPlus(aujourdhuiISO(), -21), plusTard = lirePlusTard(), auj = aujourdhuiISO();
    for (const [iso, ex] of Object.entries(hr.exceptions || {})) {
      if (!ex || iso < depuis) continue;
      const parts = [];
      if (ex.type === "X" && ex.debut && ex.fin) parts.push(["X", ex]);
      for (const k of ["tspAvant", "tsp"]) if (ex[k] && ex[k].debut && ex[k].fin) parts.push([k, ex[k]]);
      if (ex.type !== "X" && ex.plusInfo && ex.plusInfo.X && ex.plusInfo.X.debut && ex.plusInfo.X.fin) parts.push(["plusX", ex.plusInfo.X]);
      for (const [partie, o] of parts) {
        if (o.aConfirmer || o.alimente || finTS(iso, o.debut, o.fin) > maintenant) continue;
        if ((plusTard[`${iso}|${partie}`] || "") >= auj) continue;
        l.push({ iso, partie, debut: o.debut, fin: o.fin });
      }
    }
    return l.sort((a, b) => a.iso.localeCompare(b.iso));
  }
  function partieTs(ex, partie) { return !ex ? null : partie === "X" ? ex : partie === "plusX" ? ex.plusInfo && ex.plusInfo.X : ex[partie]; }
  function rendreTsAConfirmer() {
    const l = hr.config ? tsAConfirmer() : [], la = hr.config ? tsAAlimenter() : [];
    const htmlAlim = la.length ? `<h3>Temps supplémentaire à entrer <span class="pastille-n">${la.length}</span></h3>
      <p class="tsa-question">Est-ce que le temps supplémentaire a été alimenté dans le système policier ?</p>
      <ul>${la.map((t) => `<li><div><b>${esc(dateCourte(t.iso, true))}</b><small>${esc(t.partie === "plusX" ? "TS" : PARTIES_TS[t.partie].replace("Journée de temps supplémentaire", "Journée de TS"))} · ${esc(t.debut)} – ${esc(t.fin)}</small></div>
        <div class="tsc-boutons"><button type="button" class="btn-ok petit" data-tsa="oui" data-iso="${t.iso}" data-partie="${t.partie}">Oui, c'est fait</button><button type="button" class="btn-secondaire petit" data-tsa="plus-tard" data-iso="${t.iso}" data-partie="${t.partie}">Pas encore</button></div></li>`).join("")}</ul>` : "";
    const html = (l.length ? `<h3>Temps supplémentaire à confirmer <span class="pastille-n">${l.length}</span></h3>
      <p class="aide">Inscrit d'avance : l'avez-vous fait ? « Pas fait » l'enlève de votre horaire, de vos heures et de votre paie.</p>
      <ul>${l.map((t) => `<li><div><b>${esc(dateCourte(t.iso, true))}</b><small>${esc(PARTIES_TS[t.partie])}${t.debut ? ` · ${esc(t.debut)} – ${esc(t.fin)}` : ""}</small></div>
        <div class="tsc-boutons"><button type="button" class="btn-ok petit" data-tsc="fait" data-iso="${t.iso}" data-partie="${t.partie}">Fait</button><button type="button" class="btn-secondaire petit" data-tsc="non" data-iso="${t.iso}" data-partie="${t.partie}">Pas fait</button><button type="button" class="lien" data-tsc="modifier" data-iso="${t.iso}" data-partie="${t.partie}">Modifier les heures</button></div></li>`).join("")}</ul>` : "") + htmlAlim;
    for (const id of ["#ac-tsc", "#hr-tsc"]) { const el = $(id); if (!el) continue; el.innerHTML = html; el.hidden = !(l.length || la.length) || (id === "#hr-tsc" && (!!hr.vue || hr.cible === "conjoint" || hr.onglet === "stats" || !$("#hr-form").hidden)); }
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-tsa]"); if (!b) return;
    const iso = b.dataset.iso, partie = b.dataset.partie;
    if (b.dataset.tsa === "plus-tard") {
      const p = lirePlusTard(); p[`${iso}|${partie}`] = aujourdhuiISO();
      try { localStorage.setItem("pm-ts-alim-plus-tard", JSON.stringify(p)); } catch { /* facultatif */ }
      rendreTsAConfirmer(); return toast("D'accord, je vous le redemande demain.");
    }
    const o = partieTs(hr.exceptions[iso], partie); if (!o) return;
    o.alimente = aujourdhuiISO(); b.disabled = true;
    try { await sauverHoraire(); rendreTsAConfirmer(); if (etat.vue === "horaire") rendreHoraire(); toast("Noté : TS entré dans le système."); }
    catch (err) { delete o.alimente; b.disabled = false; toast(traduireErreur(err)); }
  });
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-tsc]"); if (!b) return;
    const iso = b.dataset.iso, partie = b.dataset.partie, action = b.dataset.tsc;
    if (action === "modifier") { afficherVue("horaire"); setTimeout(() => { ouvrirJour(iso); setTimeout(() => ongletJour("ts"), 150); }, 500); return; }
    const avant = JSON.parse(JSON.stringify(hr.exceptions[iso] || null));
    const ex = hr.exceptions[iso]; if (!ex) return;
    if (action === "fait") {
      if (partie === "X") { delete ex.aConfirmer; ex.confirme = aujourdhuiISO(); } else if (ex[partie]) { delete ex[partie].aConfirmer; ex[partie].confirme = aujourdhuiISO(); }
    } else {
      if (partie === "X") {
        // Journée de TS non faite : retour à la rotation (on garde la note seulement si elle n'est pas « TS du poste »)
        delete hr.exceptions[iso];
      } else {
        delete ex[partie];
        const reste = Object.keys(ex).filter((k) => !["type", "note"].includes(k));
        if (!reste.length && ex.type === quartDu(iso, hr).prevu && !(ex.note || "").replace(/ ?·? ?TS du poste/g, "").trim()) delete hr.exceptions[iso];
      }
    }
    b.disabled = true;
    try { await sauverHoraire(); rendreTsAConfirmer(); if (etat.vue === "horaire") rendreHoraire(); toast(action === "fait" ? "Temps supplémentaire confirmé." : "Temps supplémentaire retiré de votre horaire."); }
    catch (err) { if (avant) hr.exceptions[iso] = avant; else delete hr.exceptions[iso]; b.disabled = false; toast(traduireErreur(err)); }
  });

  async function sauverHoraire() {
    const conjoint = hr.conj ? { nom: hr.conj.nom, nomMoi: hr.conj.nomMoi || "", config: hr.conj.config || null, exceptions: hr.conj.exceptions || {} } : null;
    const { error } = await sb.from("horaires").upsert({ user_id: etat.profil.id, config: hr.config || {}, exceptions: hr.exceptions, conjoint, maj_le: new Date().toISOString() });
    if (error) throw error;
  }

  function rendreHoraire() { const r = rendreHoraireBase(); try { horaireNav2(); majCommunsVisibles(); } catch (e) { console.warn(e); } return r; }
  // Nouvelle barre : l'onglet Horaire montre seulement mon calendrier; le reste s'ouvre depuis ⋯
  function horaireNav2() {
    if (!nav2() || etat.vue !== "horaire" || $("#vue-horaire").classList.contains("ctx-paie")) return;
    $("#hr-onglets-vue").hidden = true;
    const o = hr.onglet;
    if (o === "calendrier") { $("#hr-partage").hidden = true; $("#hr-echanges").hidden = true; }
    if (o === "commun") { $("#hr-principal").hidden = true; $("#hr-titre").textContent = "Calendrier commun"; $("#hr-commun").open = true; }
    if (o === "partage") {
      $("#hr-principal").hidden = true; $("#hr-titre").textContent = "Échanges de quarts";
      $("#hr-echanges").hidden = false; $("#hr-echanges").open = true;
    }
  }
  function rendreHoraireBase() {
    $("#vue-horaire").classList.toggle("ctx-paie", hr.onglet === "stats" && stats.contexte === "paie");
    const src = affichee();
    const lecture = !!hr.vue;
    const conj = !lecture && hr.cible === "conjoint" && !!hr.conj;
    if (lecture) $("#hr-form").hidden = true;
    const enConfig = !$("#hr-form").hidden;
    const nomMoi = (hr.conj && hr.conj.nomMoi) || "Mon horaire";
    $("#hr-titre").textContent = lecture ? `Horaire de ${hr.vue.nom}` : conj ? `Horaire de ${hr.conj.nom}` : nomMoi;
    $("#hr-cible").hidden = lecture || !hr.conj;
    $$("[data-cible]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.cible === (conj ? "conjoint" : "moi"))));
    if (hr.conj) { $("#hr-cible-conj").textContent = hr.conj.nom; $("#hr-cible-moi").textContent = nomMoi; }
    $("#hr-renommer").hidden = lecture || !hr.conj || !$("#hr-noms").hidden;
    $("#hr-qui-bloc").hidden = conj || !hr.quiVisible;
    $("#hr-echanges").hidden = lecture || conj || enConfig || (hr.onglet === "stats" && !!affichee().config);
    $$(".hr-moi-seul").forEach((el) => (el.hidden = conj));
    $("#hr-vide-aide").textContent = conj ? `Entrez la rotation de ${hr.conj.nom} une seule fois : vous verrez ses quarts à côté des vôtres. Ce calendrier reste privé.` : "Configurez votre rotation une seule fois. L'app calcule ensuite votre horaire pour les mois à venir.";
    $("#hr-commencer").textContent = conj ? `Configurer la rotation de ${hr.conj.nom}` : "Configurer ma rotation";
    $("#hr-vide").hidden = lecture || !!affichee().config || enConfig;
    const ongletStats = hr.onglet === "stats" && !!src.config && !enConfig;
    const posteOk = (estSQ() || estAdmin()) && !lecture && !conj;
    const ongletPoste = posteOk && !enConfig && (hr.onglet === "poste" || hr.onglet === "ts");
    $$("[data-hr-vue='poste'], [data-hr-vue='ts']").forEach((b) => (b.hidden = true)); // dans « Mon poste » maintenant
    $("#hr-onglets-vue").hidden = !src.config || enConfig || ongletPoste;
    $("#hr-poste-nav").hidden = !ongletPoste;
    $("#vue-horaire").classList.toggle("mode-poste", ongletPoste);
    $("#hr-poste-vue").hidden = !ongletPoste;
    if (!lecture && !conj) $("#hr-titre").textContent = ongletPoste ? "Mon poste" : "Mon horaire";
    if (etat.vue === "horaire") majOngletCourant();
    const betaOk = estAdmin() && !lecture && !conj && !enConfig;
    $("[data-hr-vue='beta']").hidden = !betaOk;
    const ongletBeta = betaOk && hr.onglet === "beta";
    $("#hr-beta").hidden = !ongletBeta;
    if (ongletBeta) {
      $("#hr-qui-bloc").hidden = true;
      $$("[data-hr-vue]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.hrVue === "beta")));
      for (const id of ["#hr-vide", "#hr-principal", "#stats-voile", "#hr-partage", "#hr-echanges", "#hr-lecture-vide", "#hr-tsc"]) $(id).hidden = true;
      rendreBeta();
      return;
    }
    if (ongletPoste) {
      $("#hr-resume").textContent = etat.profil.unite || "";
      $("#hr-qui-bloc").hidden = true;
      $$("[data-hr-vue]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.hrVue === hr.onglet)));
      for (const id of ["#hr-vide", "#hr-principal", "#stats-voile", "#hr-partage", "#hr-echanges", "#hr-lecture-vide"]) $(id).hidden = true;
      rendrePoste();
      return;
    }
    if (ongletStats && stats.contexte === "paie") { $("#hr-onglets-vue").hidden = true; $("#hr-qui-bloc").hidden = true; $("#hr-cible").hidden = true; }
    $$("[data-hr-vue]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.hrVue === (ongletStats ? "stats" : "calendrier"))));
    $("#stats-voile").hidden = !ongletStats;
    if (ongletStats) setTimeout(() => { try { rendreStats(); } catch (e) { console.warn(e); } }, 0);
    $("#hr-principal").hidden = !src.config || enConfig || ongletStats;
    try { rendreTsAConfirmer(); } catch (e) { console.warn(e); }
    $("#hr-lecture-vide").hidden = !(lecture && !src.config);
    $("#hr-partage").hidden = lecture || conj || enConfig || ongletStats;
    $$(".hr-mes-actions").forEach((el) => (el.hidden = lecture));
    $("#hr-astuce").textContent = lecture ? "Calendrier commun, en lecture seule : rotation, congés, vacances et temps supplémentaire. Les notes, la paie et les congés personnels détaillés restent privés." : "Touchez une journée pour voir son agenda ou noter une exception. Glissez pour changer de période.";
    if (!src.config) { $("#hr-resume").textContent = lecture ? "Horaire partagé" : "Aucune rotation configurée"; return; }
    $("#hr-resume").textContent = `${lecture ? "Calendrier commun · lecture seule · " : conj ? "Calendrier 2 · privé · " : ""}Cycle de ${src.config.cycle.length} jours${src.config.hybride ? " · hybride" : ""}`;
    const auj = aujourdhuiISO();
    // Aujourd'hui
    const q = quartDu(auj);
    const travail = !!heuresJour(q.code, auj);
    $("#hr-aujourdhui").innerHTML = `
      <span class="pastille-q q q-${esc(q.code || "C")}">${esc(q.code || "–")}</span>
      <small>Aujourd'hui · ${esc(new Date().toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" }))}</small>
      <div><strong>${esc(QUARTS[q.code] ? QUARTS[q.code].nom : "—")}</strong> ${travail ? `<span class="heures">${esc(heuresDe(q.code, undefined, auj))}</span>` : ""}</div>
      ${q.note ? `<span class="note">${esc(q.note)}</span>` : ""}`;
    // 7 prochains jours
    const n0 = jourUTC(auj);
    $("#hr-semaine").innerHTML = Array.from({ length: 7 }, (_, i) => {
      const iso = isoDe(n0 + i), qq = quartDu(iso);
      const d = new Date(iso + "T12:00:00");
      return `<div class="q q-${esc(qq.code || "C")} ${i === 0 ? "auj" : ""}"><small>${esc(d.toLocaleDateString("fr-CA", { weekday: "short" }).replace(".", ""))}</small><b>${esc(qq.code || "–")}</b><small>${d.getDate()}</small></div>`;
    }).join("");
    rendreCalendrier();
  }


  /* ---------------- Calendrier façon Apple : vues Jour, Semaine, Mois, Liste, événements privés ---------------- */
  const CALENDRIERS = {
    perso: { nom: "Personnel", c: "#2F6BFF" }, travail: { nom: "Travail", c: "#E0A21B" }, famille: { nom: "Famille", c: "#1E9E5A" },
    cour: { nom: "Cour", c: "#D93644" }, formation: { nom: "Formation", c: "#7B4FC9" }, autre: { nom: "Autre", c: "#64748B" },
    echeance: { nom: "Échéance", c: "#C2410C" },
  };
  const REPETITIONS = { aucune: "Jamais", jour: "Chaque jour", semaine: "Chaque semaine", "2semaines": "Toutes les 2 semaines", mois: "Chaque mois", annee: "Chaque année" };
  const RAPPELS = [["", "Aucun", "Aucun"], ["0", "Au moment de l'événement", "Le jour même (9 h)"], ["5", "5 minutes avant"], ["15", "15 minutes avant"], ["30", "30 minutes avant"],
    ["60", "1 heure avant"], ["120", "2 heures avant"], ["1440", "1 jour avant", "La veille (9 h)"], ["2880", "2 jours avant", "2 jours avant (9 h)"], ["10080", "1 semaine avant", "1 semaine avant (9 h)"],
    ["20160", "2 semaines avant", "2 semaines avant (9 h)"], ["43200", "1 mois avant", "1 mois avant (9 h)"], ["86400", "2 mois avant", "2 mois avant (9 h)"]];
  const lireLocal = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const ecrireLocal = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } };
  const cal = { vue: lireLocal("pm-cal-vue", "mois"), date: aujourdhuiISO(), sel: aujourdhuiISO(), evs: [], chargé: false, masques: new Set(), /* choix des calendriers retiré le 27 nov. 2026 : tout est toujours affiché */ edition: null };
  const H_HEURE = 48; // hauteur d'une heure dans les vues Jour et Semaine
  const isoLoc = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const ajoutJours = (iso, n) => isoDe(jourUTC(iso) + n);
  const minuit = (iso) => new Date(iso + "T00:00:00");
  const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const heureCourte = (d) => `${d.getHours()} h${d.getMinutes() ? " " + String(d.getMinutes()).padStart(2, "0") : ""}`; // 17 h, 9 h 30
  const lundiDe = (iso) => ajoutJours(iso, -((minuit(iso).getDay() + 6) % 7));
  // Premier jour de la semaine dans le calendrier : choix du membre (Réglages › Horaire), lundi par défaut
  let semaineDimanche = false;
  try { semaineDimanche = localStorage.getItem("pm-semaine") === "dimanche"; } catch { /* stockage indisponible */ }
  const debutSemaine = (iso) => semaineDimanche ? ajoutJours(iso, -minuit(iso).getDay()) : lundiDe(iso);
  const JOURS_ENTETE = () => semaineDimanche ? ["Dim", "Lun", "Mar", "Mer", "Jeu", "Ven", "Sam"] : ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
  { const sel = document.getElementById("rg-semaine");
    if (sel) { sel.value = semaineDimanche ? "dimanche" : "lundi";
      sel.addEventListener("change", () => {
        semaineDimanche = sel.value === "dimanche";
        try { localStorage.setItem("pm-semaine", sel.value); } catch { /* facultatif */ }
        try { rendreCalendrier(); } catch { /* calendrier pas encore affiché */ }
        toast(`La semaine commence maintenant le ${sel.value}`);
      }); } }
  const avecEvenements = () => !hr.vue && hr.cible !== "conjoint"; // événements privés : jamais affichés pour un collègue ni dans le calendrier du conjoint

  async function chargerEvenements(forcer = false) {
    if (cal.chargé && !forcer) return;
    const { data, error } = await sb.from("evenements").select("*").order("debut");
    if (error) { toast(traduireErreur(error)); return; }
    cal.evs = data || [];
    cal.chargé = true;
  }

  // Toutes les occurrences (répétitions comprises) qui touchent l'intervalle [deb, fin[
  function occurrences(deb, fin) {
    const res = [];
    if (!avecEvenements()) return res;
    for (const ev of cal.evs) {
      if (cal.masques.has(ev.calendrier)) continue;
      const d0 = new Date(ev.debut), duree = new Date(ev.fin) - d0;
      const limite = ev.repetition_fin ? new Date(ev.repetition_fin + "T23:59:59") : null;
      const ajouter = (d) => { const f = new Date(d.getTime() + duree); if (d < fin && (f > deb || (duree === 0 && d >= deb))) res.push({ ev, debut: d, fin: f }); };
      if (ev.repetition === "aucune") { ajouter(d0); continue; }
      const parMois = ev.repetition === "mois" ? 1 : ev.repetition === "annee" ? 12 : 0;
      const pasJours = { jour: 1, semaine: 7, "2semaines": 14 }[ev.repetition] || 0;
      let k = parMois
        ? Math.max(0, Math.floor(((deb.getFullYear() - d0.getFullYear()) * 12 + deb.getMonth() - d0.getMonth()) / parMois) - 1 - Math.ceil(duree / (28 * MS_JOUR * parMois)))
        : Math.max(0, Math.floor((deb - d0 - duree) / (pasJours * MS_JOUR)) - 1);
      for (let i = 0; i < 1000; i++, k++) {
        const d = new Date(d0);
        if (parMois) { d.setMonth(d0.getMonth() + k * parMois); if (d.getDate() !== d0.getDate()) continue; } // 31 du mois, 29 février : sauté comme dans Calendrier
        else d.setDate(d0.getDate() + k * pasJours);
        if (d >= fin || (limite && d > limite)) break;
        ajouter(d);
      }
    }
    return res.sort((a, b) => isoLoc(a.debut).localeCompare(isoLoc(b.debut)) || (b.ev.journee - a.ev.journee) || (a.debut - b.debut));
  }
  const occDuJour = (iso) => occurrences(minuit(iso), minuit(ajoutJours(iso, 1)));
  const couleurEv = (ev) => (CALENDRIERS[ev.calendrier] || CALENDRIERS.perso).c;
  const rotationVisible = () => !cal.masques.has("rotation");
  function plageTexte(o, iso) {
    if (o.ev.journee) return "Toute la journée";
    const memeDebut = isoLoc(o.debut) === iso, memeFin = isoLoc(new Date(o.fin - 1)) === iso;
    if (memeDebut && memeFin) return `${heureCourte(o.debut)} – ${heureCourte(o.fin)}`;
    if (memeDebut) return `À partir de ${heureCourte(o.debut)}`;
    if (memeFin) return `Jusqu'à ${heureCourte(o.fin)}`;
    return "Toute la journée";
  }

  function rendreCalendrier() {
    const lecture = !!hr.vue;
    $$("[data-cal-vue]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.calVue === cal.vue)));
    $("#cal-ajout").hidden = lecture;
    $("#cal-mois").hidden = cal.vue !== "mois";
    $("#cal-temps").hidden = !["jour", "semaine"].includes(cal.vue);
    $("#cal-liste").hidden = cal.vue !== "liste";
    $("#cal-annee").hidden = cal.vue !== "annee";
    $("#hr-prec").hidden = $("#hr-suiv").hidden = cal.vue === "liste";
    $("#cal-temps").classList.toggle("une-colonne", cal.vue === "jour");
    if (cal.vue === "mois") rendreMois();
    else if (cal.vue === "liste") rendreListe();
    else if (cal.vue === "annee") rendreAnnee();
    else rendreTemps();
    $("#hr-legende").innerHTML = Object.entries(QUARTS).map(([k, v]) => `<span><i class="q q-${k}"></i>${k} ${esc(v.nom)}</span>`).join("");
  }

  // Vue Mois : grille avec le quart et des points de couleur, agenda du jour choisi en dessous (comme sur iPhone)
  // Un carré par chose dans la journée : le quart, le temps supp. (X), ce qui est ajouté « en plus », puis les événements
  function carresJour(qq, evs) {
    const c = [], rot = rotationVisible();
    if (rot && qq.code) c.push(`<span class="chip q q-${esc(qq.code)}" title="${esc(QUARTS[qq.code] ? QUARTS[qq.code].nom : qq.code)}">${esc(qq.code)}</span>`);
    if (rot && qq.code !== "X" && (qq.tsps || []).length) c.push(`<span class="chip q q-X" title="Temps supplémentaire">X</span>`);
    if (rot) for (const k of qq.plus || []) if (!(k === "X" && c.length > 1)) c.push(`<span class="chip q q-${esc(k)}" title="${esc(QUARTS[k] ? QUARTS[k].nom : k)}">${esc(k)}</span>`);
    const vusEv = new Set();
    for (const o of evs) { const cle = o.ev.id || o.ev.titre; if (vusEv.has(cle)) continue; vusEv.add(cle); const t = (o.ev.titre || "").trim(); c.push(`<span class="chip ev" style="background:${couleurEv(o.ev)}" title="${esc(t)}">${esc((t[0] || "•").toUpperCase())}</span>`); }
    if (!c.length) return "";
    const vus = c.length > 4 ? [...c.slice(0, 3), `<span class="chip plus-n">+${Math.min(c.length - 3, 9)}</span>`] : c;
    return `<span class="carres n${Math.min(vus.length, 4)}">${vus.join("")}</span>`;
  }
  // Vue Année : les 12 mois d'un coup d'œil, chaque jour coloré selon le quart; un toucher ouvre le mois
  function rendreAnnee() {
    const an = Number(cal.date.slice(0, 4)), auj = aujourdhuiISO(), rot = rotationVisible();
    $("#hr-mois").textContent = String(an);
    const ent = JOURS_ENTETE().map((j) => `<i>${j[0]}</i>`).join("");
    let html = "";
    for (let m = 1; m <= 12; m++) {
      const mm = String(m).padStart(2, "0"), premier = `${an}-${mm}-01`, debut = debutSemaine(premier), nb = new Date(an, m, 0).getDate();
      const vides = jourUTC(premier) - jourUTC(debut);
      let cases = "";
      for (let k = 0; k < vides; k++) cases += "<span></span>";
      for (let d = 1; d <= nb; d++) {
        const iso = `${an}-${mm}-${String(d).padStart(2, "0")}`, qq = rot ? quartDu(iso) : {};
        const plus = rot && ((qq.tsps || []).length || (qq.plus || []).length) ? " plus" : "";
        cases += `<span class="${qq.code ? `q q-${esc(qq.code)}` : ""}${iso === auj ? " auj" : ""}${plus}" title="${d} ${esc(QUARTS[qq.code] ? QUARTS[qq.code].nom : "")}">${d}</span>`;
      }
      const nom = new Date(an, m - 1, 15).toLocaleDateString("fr-CA", { month: "long" });
      html += `<button type="button" class="an-mois${auj.slice(0, 7) === `${an}-${mm}` ? " courant" : ""}" data-an-mois="${premier}" aria-label="Ouvrir ${esc(nom)} ${an}"><b>${esc(nom)}</b><div class="an-grille">${ent}${cases}</div></button>`;
    }
    $("#cal-annee").innerHTML = html;
    $$("[data-an-mois]").forEach((b) => b.addEventListener("click", () => {
      const p = b.dataset.anMois; cal.date = p; cal.sel = auj.slice(0, 7) === p.slice(0, 7) ? auj : p; changerVue("mois");
    }));
  }
  // Grille claire (à l'essai pour l'administrateur) : un seul mot par case, congés vides, TS en rouge
  const grilleClaire = () => nav2();
  const MOT_CASE = { J: "Jour", S: "Soir", N: "Nuit", V: "Vac.", X: "TS", F: "Form.", T: "Cour", H: "Férié", M: "Mal.", L: "Mal.", A: "Acc.", O: "Fam.", E: "Fam.", P: "Par.", B: "Banque", D: "Repris", Y: "Synd.", U: "S. trait." };
  function caseClaire(qq, evs) {
    const rot = rotationVisible(), ts = rot && qq.code !== "X" && ((qq.tsps || []).length || (qq.plus || []).includes("X"));
    let mot = rot && qq.code && qq.code !== "C" ? MOT_CASE[qq.code] || qq.code : "";
    let cls = rot && qq.code ? `m-${qq.code}` : "";
    if (rot && qq.code === "C" && ts) { mot = "TS"; cls = "m-X"; }
    const vus = new Set(), points = [];
    for (const o of evs) { const k = o.ev.id || o.ev.titre; if (vus.has(k) || points.length >= 3) continue; vus.add(k); points.push(`<i style="background:${couleurEv(o.ev)}"></i>`); }
    return `${points.length ? `<span class="g2-ev">${points.join("")}</span>` : ""}${mot ? `<span class="g2-mot ${cls}">${esc(mot)}</span>` : ""}${ts && mot !== "TS" ? `<span class="g2-ts">+TS</span>` : ""}`;
  }
  function rendreMois() {
    const [a, m] = cal.date.split("-").map(Number);
    $("#hr-mois").textContent = new Date(a, m - 1, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    const debutGrille = debutSemaine(`${a}-${String(m).padStart(2, "0")}-01`);
    const nbJoursMois = new Date(a, m, 0).getDate();
    const nbSemaines = Math.ceil((jourUTC(`${a}-${String(m).padStart(2, "0")}-01`) - jourUTC(debutGrille) + nbJoursMois) / 7);
    const occs = occurrences(minuit(debutGrille), minuit(ajoutJours(debutGrille, nbSemaines * 7)));
    const parJour = {};
    for (const o of occs) {
      for (let d = isoLoc(o.debut); d <= isoLoc(new Date(Math.max(o.fin - 1, o.debut))); d = ajoutJours(d, 1)) (parJour[d] = parJour[d] || []).push(o);
    }
    const auj = aujourdhuiISO();
    let html = JOURS_ENTETE().map((j) => `<span class="jsem">${j}</span>`).join("");
    for (let i = 0; i < nbSemaines * 7; i++) {
      const iso = ajoutJours(debutGrille, i), qq = quartDu(iso);
      const dansMois = Number(iso.slice(5, 7)) === m;
      const evs = parJour[iso] || [];
      html += `<button data-jour="${iso}" class="${dansMois ? "" : "hors"} ${iso === auj ? "auj" : ""} ${iso === cal.sel ? "choisi" : ""} ${qq.exception && rotationVisible() ? "exc" : ""}" aria-label="${esc(new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" }))} : ${esc(QUARTS[qq.code] ? QUARTS[qq.code].nom : "aucun quart")}${evs.length ? `, ${evs.length} événement${evs.length > 1 ? "s" : ""}` : ""}">
        <span class="num">${Number(iso.slice(8))}</span>${grilleClaire() ? caseClaire(qq, evs) : carresJour(qq, evs)}${affichee() === hr && estJourPaie(iso) ? `<span class="paie-jour" title="Jour de paie">$</span>` : ""}</button>`.replace("<button", affichee() === hr && estJourPaie(iso) ? '<button data-paie="1"' : "<button");
    }
    $("#hr-grille").innerHTML = html;
    $("#hr-grille").classList.toggle("g2", grilleClaire());
    $$("#hr-grille button").forEach((b) => b.addEventListener("click", () => { cal.sel = b.dataset.jour; rendreMois(); }));
    rendreAgenda(cal.sel);
  }

  // Congé des Fêtes (art. 24) : 7 jours regroupés à Noël ou au Jour de l'An
  const fetes = { periode: "noel", plan: [] };
  function anneeFetes() { const a = aujourdhuiISO(); return +a.slice(5, 7) === 1 && +a.slice(8, 10) <= 4 ? +a.slice(0, 4) - 1 : +a.slice(0, 4); }
  function planFetes() {
    const y = anneeFetes(), debut = fetes.periode === "noel" ? `${y}-12-22` : `${y}-12-29`;
    let soldeD = 0; try { if (etat.paie && etat.paie.date_entree) soldeD = banquesSQ().cd.solde; } catch { /* sans banques */ }
    const reste = $("#fetes-reste").value, plan = [];
    for (let i = 0; i < 7; i++) {
      const iso = isoPlus(debut, i), q = quartDu(iso, hr), ex = (hr.exceptions || {})[iso];
      if (ex && !["H", "V", "B", "D", "C"].includes(ex.type)) { plan.push({ iso, code: ex.type, garde: true }); continue; }
      if (!["J", "S", "N"].includes(q.prevu)) { plan.push({ iso, code: "C", hebdo: true }); continue; }
      const h = heuresAbsence(iso);
      if (soldeD >= h && h > 0) { soldeD -= h; plan.push({ iso, code: "D", h }); }
      else plan.push({ iso, code: reste, h });
    }
    return plan;
  }
  function rendreFetes() {
    $$("[data-fetes]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.fetes === fetes.periode)));
    fetes.plan = planFetes();
    $("#fetes-liste").innerHTML = fetes.plan.map((p) => `<li><span>${esc(dateCourte(p.iso, "jour"))}</span><span class="q q-${esc(p.code)}">${esc(p.code)}</span><small>${p.garde ? "Déjà modifiée : laissée telle quelle" : p.hebdo ? "Congé hebdomadaire" : `${esc(QUARTS[p.code].nom)}${p.h ? ` · ${fmtH(p.h)}` : ""}`}</small></li>`).join("");
    const tot = (c) => fetes.plan.filter((p) => p.code === c && !p.garde).reduce((s, p) => s + (p.h || 0), 0);
    $("#fetes-note").textContent = `Utilise ${["D", "H", "V", "B"].filter((c) => tot(c)).map((c) => `${fmtH(tot(c))} de ${QUARTS[c].nom.toLowerCase()}`).join(", ") || "seulement des congés hebdomadaires"}. Choix entre le 1ᵉʳ juillet et le 15 septembre par ancienneté, sinon au plus tard le 31 octobre au premier qui le demande (24.01). L'horaire des Fêtes est affiché au plus tard le 30 novembre (24.02 g).`;
  }
  function ouvrirFetes() { rendreFetes(); $("#fetes-voile").hidden = false; }
  $$("[data-fetes]").forEach((b) => b.addEventListener("click", () => { fetes.periode = b.dataset.fetes; rendreFetes(); }));
  $("#fetes-reste").addEventListener("change", rendreFetes);
  $("#fetes-fermer").addEventListener("click", () => ($("#fetes-voile").hidden = true));
  $("#fetes-voile").addEventListener("click", (e) => { if (e.target.id === "fetes-voile") e.target.hidden = true; });
  $("#fetes-ok").addEventListener("click", async () => {
    const sauvegarde = { ...(hr.exceptions || {}) };
    hr.exceptions = hr.exceptions || {};
    let n = 0;
    for (const p of fetes.plan) { if (p.garde || p.hebdo) continue; hr.exceptions[p.iso] = { type: p.code, note: "Congé des Fêtes" }; n++; }
    try { await sauverHoraire(); $("#fetes-voile").hidden = true; rendreHoraire(); toast(`Congé des Fêtes inscrit (${n} jour${n > 1 ? "s" : ""})`); }
    catch (e) { hr.exceptions = sauvegarde; toast(traduireErreur(e)); }
  });

  // Repos et durée du travail (12.16, annexe I 1.6) : alertes pour la journée choisie
  function intervallesTravail(iso, src = affichee()) {
    const q = quartDu(iso, src), base = jourUTC(iso) * 1440, res = [];
    const ajouter = (h, quoi) => { if (!h) return; const [a, b] = h.map((t) => { const [x, y] = t.split(":").map(Number); return x * 60 + y; }); res.push({ d: base + a, f: base + (b <= a ? b + 1440 : b), quoi }); };
    if (["J", "S", "N", "X", "F", "T"].includes(q.code)) ajouter(heuresJour(q.code, iso, src), QUARTS[q.code].nom.toLowerCase());
    q.tsps.forEach((t) => ajouter([t.debut, t.fin], "temps supplémentaire"));
    return res;
  }
  function alertesRepos(iso, src = affichee()) {
    const tout = [-1, 0, 1].flatMap((k) => intervallesTravail(isoPlus(iso, k), src)).sort((a, b) => a.d - b.d);
    // Regrouper le travail continu (moins de 30 min d'arrêt)
    const blocs = [];
    for (const it of tout) { const der = blocs[blocs.length - 1]; if (der && it.d - der.f <= 30) der.f = Math.max(der.f, it.f); else blocs.push({ d: it.d, f: it.f }); }
    const jour0 = jourUTC(iso) * 1440, jour1 = jour0 + 1440, alertes = [];
    const touche = (b) => b.f > jour0 && b.d < jour1;
    const hhmm = (m) => fmtH(m / 60);
    blocs.forEach((b, i) => {
      if (!touche(b)) return;
      const duree = b.f - b.d;
      if (duree >= 17 * 60) alertes.push(`Travail continu de ${hhmm(duree)} : vous avez droit à 8 h de repos consécutives sans perte de traitement (12.16).`);
      else if (duree > 14 * 60) alertes.push(`${hhmm(duree)} de travail : vous pouvez refuser plus de 14 h par 24 h ou plus de 2 h au-delà de votre journée, sauf urgence (12.16).`);
      const suiv = blocs[i + 1];
      if (suiv && suiv.d - b.f < 8 * 60) alertes.push(`Seulement ${hhmm(suiv.d - b.f)} de repos avant le quart suivant. Si c'est à cause d'une assignation à la cour ou des Fêtes, le repos est prolongé jusqu'à 8 h sans perte de traitement (annexe I, 1.6).`);
    });
    return [...new Set(alertes)];
  }

  function rendreAgenda(iso) {
    const lecture = !!hr.vue, qq = quartDu(iso), occs = occDuJour(iso);
    const travail = !!heuresJour(qq.code, iso);
    const peutOffrir = ECHANGES_OFFERTS && !lecture && hr.cible !== "conjoint" && ["J", "S", "N", "X"].includes(qq.code) && iso >= aujourdhuiISO();
    $("#cal-agenda").innerHTML = `
      <h4>${esc(new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" }))}</h4>
      ${rotationVisible() && qq.code && !(qq.code === "C" && !qq.note && (!qq.tsps.length || grilleClaire())) ? `<button type="button" class="ag-quart${grilleClaire() && qq.code === "X" ? " ag-ts" : ""}" data-quart="${iso}">
        ${grilleClaire() && qq.code === "X" ? `<span class="chip-grand ts-chip">TS</span>` : `<span class="chip-grand q q-${esc(qq.code)}">${esc(qq.code)}</span>`}
        <span><b>${esc(grilleClaire() && qq.code === "X" ? "TS · journée complète" : QUARTS[qq.code].nom)}</b>${travail ? ` <span class="ref">${esc(heuresDe(qq.code, undefined, iso))}</span>` : ""}${qq.motif ? `<small>${esc(qq.motif)}</small>` : ""}${grilleClaire() && qq.code === "X" && alimOffert() ? (() => { const ex = (affichee().exceptions || {})[iso] || {}; return ex.alimente ? `<small class="ts-statut ok">✓ Entré dans le système</small>` : !ex.aConfirmer && ex.debut && finTS(iso, ex.debut, ex.fin) <= new Date() ? `<small class="ts-statut">À entrer dans le système</small>` : ""; })() : ""}${(grilleClaire() ? [] : qq.tsps).filter((t) => t.moment !== "plus").map((t) => `<small class="tsp-ligne">${grilleClaire() ? `+ TS ${t.moment === "avant" ? "avant le quart" : "après le quart"}` : `+ Temps supp. ${t.moment === "avant" ? "avant" : "après"}`} : ${esc(t.debut)} – ${esc(t.fin)}${+t.maj === 2 ? " (× 2)" : ""}${t.pris === "banque" ? " · compensé" : ""}${alimOffert() ? (t.alimente ? " · ✓ entré dans le système" : t.aConfirmer ? "" : finTS(iso, t.debut, t.fin) <= new Date() ? " · à entrer dans le système" : "") : ""}</small>`).join("")}${qq.note ? `<small>${esc(qq.note)}</small>` : ""}</span>
        ${lecture ? "" : `<i>Modifier</i>`}</button>${grilleClaire() && rotationVisible() ? qq.tsps.filter((t) => t.moment !== "plus").map((t) => {
          // TS toujours séparé du quart régulier, en dessous
          const [a, b] = [t.debut, t.fin].map((h) => { const [x, y] = String(h).split(":").map(Number); return x * 60 + (y || 0); });
          let d = b - a; if (d <= 0) d += 1440;
          const duree = `${Math.floor(d / 60)} h${d % 60 ? " " + String(d % 60).padStart(2, "0") : ""}`;
          const quoi = qq.code === "C" || !travail ? "TS (jour de congé)" : t.moment === "avant" ? "TS avant le quart" : "TS après le quart";
          const statut = !alimOffert() ? "" : t.alimente ? `<small class="ts-statut ok">✓ Entré dans le système</small>` : !t.aConfirmer && finTS(iso, t.debut, t.fin) <= new Date() ? `<small class="ts-statut">À entrer dans le système</small>` : "";
          return `<button type="button" class="ag-quart ag-ts" data-quart="${iso}"><span class="chip-grand ts-chip">TS</span>
            <span><b>${esc(quoi)}</b> <span class="ref">${esc(t.debut)} – ${esc(t.fin)}</span><small>${esc(duree)}${+t.maj === 2 ? " · payé × 2" : ""}${t.pris === "banque" ? " · compensé en banque" : ""}${t.aConfirmer ? " · à confirmer" : ""}</small>${statut}</span>
            ${lecture ? "" : `<i>Modifier</i>`}</button>`; }).join("") : ""}${peutOffrir ? `<button type="button" class="lien ag-offrir" data-offrir="${iso}">Offrir ce quart à mon poste</button>` : ""}` : ""}
      ${rotationVisible() ? (qq.plus || []).map((k) => { const inf = ((affichee().exceptions || {})[iso] || {}).plusInfo?.[k] || {};
        const tsPlus = grilleClaire() && k === "X";
        return `<div class="ag-quart ag-plus-ligne${tsPlus ? " ag-ts" : ""}" data-plus-ligne="${esc(k)}">
        ${tsPlus ? `<span class="chip-grand ts-chip">TS</span>` : `<span class="chip-grand q q-${esc(k)}">${esc(k)}</span>`}
        <span><b>${esc(tsPlus ? (qq.code === "C" || !travail ? "TS (jour de congé)" : "TS en plus du quart") : QUARTS[k].nom)}</b><small>${tsPlus ? (inf.debut ? `${esc(inf.debut)} – ${esc(inf.fin)}` : "Heures à ajouter") : `Ajouté en plus${inf.debut ? ` · ${esc(inf.debut)} – ${esc(inf.fin)}` : ""}`}${inf.comme ? ` · fait comme ${inf.comme === "sergent" ? "sergent" : "agent"}` : ""}${inf.pris === "banque" ? " · compensé" : ""}</small>${tsPlus && alimOffert() && inf.debut ? (inf.alimente ? `<small class="ts-statut ok">✓ Entré dans le système</small>` : !inf.aConfirmer && finTS(iso, inf.debut, inf.fin) <= new Date() ? `<small class="ts-statut">À entrer dans le système</small>` : "") : ""}${inf.note ? `<small>${esc(inf.note)}</small>` : ""}${k === "X" && !inf.debut && !lecture ? `<small class="tsp-ligne">Ajoutez les heures pour qu'il compte dans la paie</small>` : ""}</span>
        ${lecture ? "" : `<span class="ag-plus-actions"><button type="button" class="lien" data-ag-modifier="${esc(k)}" data-iso="${iso}">Modifier</button><button type="button" class="lien" data-ag-retirer="${esc(k)}" data-iso="${iso}">Retirer</button></span>`}</div>`; }).join("") : ""}
      ${affichee() === hr && estJourPaie(iso) ? `<div class="ag-paie"><span class="paie-jour grand">$</span><span><b>Jour de paie</b><small>Paie aux deux semaines (jeudi)</small></span></div>` : ""}
      ${(() => { try { const al = estSQ() ? alertesRepos(iso) : []; return al.map((a) => `<p class="ag-alerte">${esc(a)}</p>`).join(""); } catch { return ""; } })()}
      ${occs.map((o) => `<button type="button" class="ag-ev" data-ev="${o.ev.id}" data-occ="${o.debut.toISOString()}" style="--c:${couleurEv(o.ev)}">
        <span class="ag-heure">${esc(plageTexte(o, iso))}</span><span><b>${esc(o.ev.titre)}</b>${o.ev.lieu ? `<small>${esc(o.ev.lieu)}</small>` : ""}</span></button>`).join("")}
`;
    brancherCal($("#cal-agenda"));
    $$("[data-ag-retirer]", $("#cal-agenda")).forEach((b) => b.addEventListener("click", () => retirerPlus(b.dataset.iso, b.dataset.agRetirer)));
    $$("[data-ag-modifier]", $("#cal-agenda")).forEach((b) => b.addEventListener("click", () => editerPlus(b.dataset.iso, b.dataset.agModifier)));
  }
  // Modifier un élément « en plus » en tout temps : type, heures, note; pour le temps supp. : taux, situation, payé ou compensé, fait comme
  function editerPlus(iso, code) {
    const ligne = $(`#cal-agenda [data-plus-ligne="${code}"]`); if (!ligne) return;
    const ex = hr.exceptions[iso] || {}, inf = (ex.plusInfo || {})[code] || {};
    const desig = estSQ() && designationPlus30(iso);
    const codes = Object.keys(QUARTS).filter((k) => k === code || (k !== ex.type && !(ex.plus || []).includes(k)));
    ligne.outerHTML = `<form class="ag-plus-form panneau" data-plus-form="${esc(code)}" novalidate>
      <label class="ref">Type</label>
      <select name="type">${codes.map((k) => `<option value="${esc(k)}"${k === code ? " selected" : ""}>${esc(k)} · ${esc(QUARTS[k].nom)}</option>`).join("")}</select>
      <label class="ref">Heures (facultatif)</label>
      <div class="fc-ligne"><input type="time" name="debut" value="${esc(inf.debut || "")}" aria-label="Début"><span>à</span><input type="time" name="fin" value="${esc(inf.fin || "")}" aria-label="Fin"></div>
      <div class="ag-plus-ts" ${code === "X" ? "" : "hidden"}>
        <select name="maj" aria-label="Taux"><option value="1.5">Temps et demi (1 ½)</option><option value="2"${+inf.maj === 2 ? " selected" : ""}>Temps double (art. 12.02)</option></select>
        <select name="rappel" aria-label="Situation"><option value="hors">Rappel séparé de mon quart (min. 3 h × 1,5)</option><option value=""${inf.rappel === "" ? " selected" : ""}>Temps supplémentaire planifié, sans minimum</option></select>
        <select name="pris" aria-label="Payé ou compensé"><option value="paie">Temps payé (sur la paie)</option><option value="banque"${inf.pris === "banque" ? " selected" : ""}>Temps compensé (banque de temps)</option></select>
        ${desig ? `<select name="comme" aria-label="Fait dans quel emploi"><option value="agent">Fait dans mon emploi (mon salaire habituel)</option><option value="sergent"${inf.comme === "sergent" ? " selected" : ""}>Fait comme ${esc(EMPLOIS_SQ[designationDu(iso)].nom.toLowerCase())} (emploi remplacé, 17.04 d)</option></select>` : ""}
      </div>
      <label class="ref">Note (facultatif)</label>
      <input name="note" maxlength="140" value="${esc(inf.note || "")}" placeholder="Ex. cour, formation, rappel">
      <div class="fc-ligne"><button type="submit" class="btn-principal petit">Enregistrer</button><button type="button" class="lien" data-plus-annuler>Annuler</button></div>
    </form>`;
    const f = $(`#cal-agenda [data-plus-form="${code}"]`);
    f.type.addEventListener("change", () => { $(".ag-plus-ts", f).hidden = f.type.value !== "X"; });
    $("[data-plus-annuler]", f).addEventListener("click", () => rendreHoraire());
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nouveau = f.type.value, debut = f.debut.value, fin = f.fin.value;
      if ((debut && !fin) || (!debut && fin)) return toast("Indiquez l'heure de début et de fin");
      const estTS = nouveau === "X";
      if (estTS && f.comme && debut && !f.comme.value) { f.comme.classList.add("a-choisir"); f.comme.focus(); return toast("Choisissez : temps supplémentaire fait comme sergent ou comme agent"); }
      const avant = JSON.parse(JSON.stringify(hr.exceptions[iso] || null));
      const cur = hr.exceptions[iso] || { type: quartDu(iso, hr).prevu, note: "" };
      cur.plus = [...new Set((cur.plus || []).map((k) => (k === code ? nouveau : k)))];
      const info = { ...(debut ? { debut, fin } : {}), ...(f.note.value.trim() ? { note: f.note.value.trim() } : {}),
        ...(estTS ? { ...(f.maj.value === "2" ? { maj: 2 } : {}), rappel: f.rappel.value, ...(f.pris.value === "banque" ? { pris: "banque" } : {}), ...(f.comme && f.comme.value ? { comme: f.comme.value } : {}) } : {}) };
      const pi = { ...(cur.plusInfo || {}) }; delete pi[code];
      if (Object.keys(info).some((k) => k !== "rappel") || (estTS && debut)) pi[nouveau] = info;
      if (Object.keys(pi).length) cur.plusInfo = pi; else delete cur.plusInfo;
      hr.exceptions[iso] = cur;
      try { await sauverHoraire(); rendreHoraire(); toast("Modification enregistrée"); }
      catch (err) { if (avant) hr.exceptions[iso] = avant; else delete hr.exceptions[iso]; toast(traduireErreur(err)); }
    });
    setTimeout(() => f.scrollIntoView({ block: "nearest", behavior: "smooth" }), 50);
  }

  // Vues Jour et Semaine : grille horaire avec les quarts en bandes et les événements positionnés
  function rendreTemps() {
    const jours = cal.vue === "jour" ? [cal.date] : Array.from({ length: 7 }, (_, i) => ajoutJours(debutSemaine(cal.date), i));
    const premier = minuit(jours[0]), dernier = minuit(jours[jours.length - 1]);
    $("#hr-mois").textContent = cal.vue === "jour"
      ? premier.toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" })
      : `${premier.toLocaleDateString("fr-CA", { day: "numeric", month: premier.getMonth() === dernier.getMonth() ? undefined : "short" })} – ${dernier.toLocaleDateString("fr-CA", { day: "numeric", month: "short", year: "numeric" })}`;
    const auj = aujourdhuiISO(), lecture = !!hr.vue;
    $("#cal-entetes").innerHTML = `<span></span>` + jours.map((iso) => {
      const d = minuit(iso);
      return `<button type="button" data-allerjour="${iso}" class="${iso === auj ? "auj" : ""}"><small>${esc(d.toLocaleDateString("fr-CA", { weekday: "short" }).replace(".", ""))}</small><b>${d.getDate()}</b></button>`;
    }).join("");
    $("#cal-jourentier").innerHTML = `<span class="ref">jour</span>` + jours.map((iso) => {
      const qq = quartDu(iso);
      const entiers = occDuJour(iso).filter((o) => o.ev.journee || (o.fin - o.debut >= MS_JOUR));
      return `<div>${qq.code && rotationVisible() ? `<button type="button" class="chip q q-${esc(qq.code)}" data-quart="${iso}" title="${esc(QUARTS[qq.code].nom)}">${esc(cal.vue === "jour" ? QUARTS[qq.code].nom : qq.code)}</button>` : ""}
        ${entiers.map((o) => `<button type="button" class="ev-entier" data-ev="${o.ev.id}" data-occ="${o.debut.toISOString()}" style="--c:${couleurEv(o.ev)}">${esc(o.ev.titre)}</button>`).join("")}</div>`;
    }).join("");
    $("#cal-heures").innerHTML = Array.from({ length: 24 }, (_, h) => `<span>${h ? `${h} h` : ""}</span>`).join("");
    $("#cal-colonnes").innerHTML = jours.map((iso) => {
      const debutJ = minuit(iso), finJ = minuit(ajoutJours(iso, 1));
      let bandes = "";
      if (rotationVisible()) {
        // Quart du jour, et la fin d'un quart de nuit commencé la veille
        for (const [jourQ, decal] of [[iso, 0], [ajoutJours(iso, -1), -1]]) {
          const qq = quartDu(jourQ);
          const h = heuresJour(qq.code, jourQ);
          if (!h) continue;
          const [h0, m0] = h[0].split(":").map(Number), [h1, m1] = h[1].split(":").map(Number);
          let a = h0 * 60 + m0, b = h1 * 60 + m1;
          if (b <= a) b += 1440;
          a += decal * 1440; b += decal * 1440;
          const top = Math.max(a, 0), bas = Math.min(b, 1440);
          if (bas <= top) continue;
          bandes += `<div class="cal-bande q q-${qq.code}" style="top:${top * H_HEURE / 60}px;height:${(bas - top) * H_HEURE / 60}px"><span>${esc(QUARTS[qq.code].nom)} ${esc(h[0])}–${esc(h[1])}</span></div>`;
        }
      }
      // Événements avec heure : colonnes côte à côte quand ils se chevauchent
      const occs = occurrences(debutJ, finJ).filter((o) => !o.ev.journee && o.fin - o.debut < MS_JOUR);
      const blocs = occs.map((o) => ({ o, a: Math.max(0, (o.debut - debutJ) / 60000), b: Math.min(1440, (o.fin - debutJ) / 60000) }));
      const voies = []; let groupe = [], finGroupe = -1, html = "";
      const vider = () => { const n = Math.max(1, ...groupe.map((x) => x.voie + 1)); groupe.forEach((x) => (x.n = n)); groupe = []; };
      for (const x of blocs) {
        if (x.a >= finGroupe && groupe.length) { vider(); voies.length = 0; }
        let v = voies.findIndex((f) => f <= x.a); if (v < 0) { v = voies.length; voies.push(0); }
        voies[v] = Math.max(x.b, x.a + 20); x.voie = v; groupe.push(x); finGroupe = Math.max(finGroupe, voies[v]);
      }
      if (groupe.length) vider();
      for (const x of blocs) {
        const haut = Math.max(22, (x.b - x.a) * H_HEURE / 60);
        html += `<button type="button" class="cal-ev" data-ev="${x.o.ev.id}" data-occ="${x.o.debut.toISOString()}" style="--c:${couleurEv(x.o.ev)};top:${x.a * H_HEURE / 60}px;height:${haut}px;left:calc(${(x.voie / x.n) * 100}% + 2px);width:calc(${100 / x.n}% - 4px)">
          <b>${esc(x.o.ev.titre)}</b>${haut > 34 ? `<small>${esc(heureCourte(x.o.debut))}${x.o.ev.lieu ? " · " + esc(x.o.ev.lieu) : ""}</small>` : ""}</button>`;
      }
      const maintenant = iso === auj ? `<div class="cal-maintenant" style="top:${(new Date().getHours() * 60 + new Date().getMinutes()) * H_HEURE / 60}px"></div>` : "";
      return `<div class="cal-col ${iso === auj ? "auj" : ""}" data-col="${iso}">${bandes}${html}${maintenant}</div>`;
    }).join("");
    brancherCal($("#cal-temps"));
    if (!lecture) $$("#cal-colonnes .cal-col").forEach((col) => col.addEventListener("click", (e) => {
      if (e.target !== col && !e.target.classList.contains("cal-bande")) return;
      const y = e.clientY - col.getBoundingClientRect().top;
      const h = Math.min(23, Math.max(0, Math.floor(y / H_HEURE)));
      editerEvenement(null, { iso: col.dataset.col, heure: `${String(h).padStart(2, "0")}:00` });
    }));
    // Défile vers le début de la journée (ou l'heure actuelle)
    const cible = jours.includes(auj) ? Math.max(0, new Date().getHours() - 2) : 7;
    requestAnimationFrame(() => { $("#cal-defile").scrollTop = cible * H_HEURE; });
  }

  // Vue Liste : événements à venir, ou résultats de recherche
  function rendreListe() {
    $("#hr-mois").textContent = "À venir";
    const q = $("#cal-recherche").value.trim().toLowerCase();
    const auj = aujourdhuiISO();
    let occs;
    if (q) {
      $("#hr-mois").textContent = "Recherche";
      occs = occurrences(minuit(ajoutJours(auj, -365)), minuit(ajoutJours(auj, 366)))
        .filter((o) => [o.ev.titre, o.ev.lieu, o.ev.notes].some((t) => (t || "").toLowerCase().includes(q)));
    } else occs = occurrences(minuit(auj), minuit(ajoutJours(auj, 120)));
    occs = occs.slice(0, 250);
    if (!avecEvenements()) { $("#cal-liste-contenu").innerHTML = `<p class="vide">Les événements de vos collègues restent privés.</p>`; return; }
    if (!occs.length) {
      $("#cal-liste-contenu").innerHTML = `<p class="vide">${q ? "Aucun événement ne correspond à cette recherche." : "Aucun événement dans les 4 prochains mois. Touchez + pour en ajouter un."}</p>`;
      return;
    }
    let html = "", jourCourant = "";
    for (const o of occs) {
      const iso = isoLoc(o.debut);
      if (iso !== jourCourant) {
        if (jourCourant) html += `</div>`;
        jourCourant = iso;
        const qq = quartDu(iso);
        html += `<h4 class="liste-jour ${iso === auj ? "auj" : ""}">${esc(new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long", year: iso.slice(0, 4) === auj.slice(0, 4) ? undefined : "numeric" }))}
          ${qq.code && rotationVisible() ? `<span class="chip q q-${esc(qq.code)}">${esc(qq.code)}</span>` : ""}</h4><div class="liste-groupe">`;
      }
      html += `<button type="button" class="ag-ev" data-ev="${o.ev.id}" data-occ="${o.debut.toISOString()}" style="--c:${couleurEv(o.ev)}">
        <span class="ag-heure">${esc(plageTexte(o, iso))}</span><span><b>${esc(o.ev.titre)}</b>${o.ev.lieu ? `<small>${esc(o.ev.lieu)}</small>` : ""}</span></button>`;
    }
    $("#cal-liste-contenu").innerHTML = html + "</div>";
    brancherCal($("#cal-liste-contenu"));
  }
  $("#cal-recherche").addEventListener("input", () => rendreListe());

  function brancherCal(racine) {
    $$("[data-ev]", racine).forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (!hr.vue) editerEvenement(cal.evs.find((x) => x.id === b.dataset.ev)); }));
    $$("[data-ajout]", racine).forEach((b) => b.addEventListener("click", () => editerEvenement(null, { iso: b.dataset.ajout })));
    $$("[data-quart]", racine).forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); ouvrirJour(b.dataset.quart); }));
    $$("[data-offrir]", racine).forEach((b) => b.addEventListener("click", () => ouvrirOffre(b.dataset.offrir)));
    $$("[data-allerjour]", racine).forEach((b) => b.addEventListener("click", () => { cal.date = cal.sel = b.dataset.allerjour; changerVue("jour"); }));
  }

  function changerVue(v) { cal.vue = v; ecrireLocal("pm-cal-vue", v); rendreCalendrier(); }
  $$("[data-cal-vue]").forEach((b) => b.addEventListener("click", () => { if (cal.vue === "mois" || cal.vue === "liste") cal.date = cal.sel; else if (cal.vue === "annee" && b.dataset.calVue !== "annee") cal.date = cal.sel = cal.date.slice(0, 4) === cal.sel.slice(0, 4) ? cal.sel : cal.date; changerVue(b.dataset.calVue); }));
  function deplacer(sens) {
    if (cal.vue === "mois") { const d = minuit(cal.date.slice(0, 8) + "01"); d.setMonth(d.getMonth() + sens); cal.date = isoLoc(d); const [a, m] = cal.sel.split("-"); if (`${a}-${m}` !== cal.date.slice(0, 7)) cal.sel = cal.date; }
    else if (cal.vue === "annee") { const an = Number(cal.date.slice(0, 4)) + sens; cal.date = `${an}${cal.date.slice(4, 8)}01`; }
    else if (cal.vue === "semaine") cal.date = cal.sel = ajoutJours(cal.date, 7 * sens);
    else if (cal.vue === "jour") cal.date = cal.sel = ajoutJours(cal.date, sens);
    rendreCalendrier();
  }
  $("#hr-prec").addEventListener("click", () => deplacer(-1));
  $("#hr-suiv").addEventListener("click", () => deplacer(1));
  $("#hr-auj").addEventListener("click", () => { cal.date = cal.sel = aujourdhuiISO(); if (cal.vue === "liste") $("#cal-recherche").value = ""; rendreCalendrier(); });
  // « + » : modifier le quart du jour choisi, ou ajouter un événement
  const menuPlus = $("#cal-plus-menu");
  const fermerMenuPlus = () => { menuPlus.hidden = true; $("#cal-ajout").setAttribute("aria-expanded", "false"); };
  $("#cal-ajout").addEventListener("click", (e) => {
    e.stopPropagation();
    const iso = cal.vue === "liste" ? aujourdhuiISO() : cal.sel;
    const titre = new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
    // « + » ouvre directement la journée (quart, temps supp., vacances…), sans menu
    fermerMenuPlus(); ouvrirJour(iso); void titre;
    // Ajout rapide : toucher un choix l'ajoute tout de suite (sauf s'il demande des détails : motif ou temps supp.)
    hr.ajoutRapide = true;
    $("#hr-jour-prevu").textContent += " · Touchez un choix pour l'ajouter.";
  });
  $$("[data-plus]", menuPlus).forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation(); fermerMenuPlus();
    const iso = cal.vue === "liste" ? aujourdhuiISO() : cal.sel;
    if (b.dataset.plus === "quart") ouvrirJour(iso); else if (b.dataset.plus === "fetes") ouvrirFetes(); else editerEvenement(null, { iso });
  }));
  document.addEventListener("click", (e) => { if (!menuPlus.hidden && !menuPlus.contains(e.target)) fermerMenuPlus(); });
  // Glisser pour changer de période
  {
    let x0 = null, y0 = 0;
    $("#cal-zone").addEventListener("touchstart", (e) => { if (e.touches.length === 1) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; } }, { passive: true });
    $("#cal-zone").addEventListener("touchend", (e) => {
      if (x0 === null || cal.vue === "liste") return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) deplacer(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  // Calendriers affichés
  function rendreCalendriersChoix() {
    const lignes = [["rotation", "Rotation (quarts de travail)", "var(--ambre-vif)"], ...Object.entries(CALENDRIERS).map(([k, v]) => [k, v.nom, v.c])];
    $("#cals-liste").innerHTML = lignes.map(([k, nom, c]) => `<label class="ev-ligne interrupteur" for="cal-m-${k}">
      <span class="interrupteur-txt"><span class="cal-pastille" style="background:${c}"></span>${esc(nom)}</span>
      <input type="checkbox" id="cal-m-${k}" data-masque="${k}" role="switch" ${cal.masques.has(k) ? "" : "checked"}><span class="interrupteur-piste" aria-hidden="true"></span></label>`).join("");
    $$("[data-masque]").forEach((c) => c.addEventListener("change", () => {
      if (c.checked) cal.masques.delete(c.dataset.masque); else cal.masques.add(c.dataset.masque);
      ecrireLocal("pm-cal-masques", [...cal.masques]);
      rendreCalendrier();
    }));
  }
  $("#cal-calendriers").addEventListener("click", () => { rendreCalendriersChoix(); $("#cals-voile").hidden = false; });
  $("#cals-fermer").addEventListener("click", () => ($("#cals-voile").hidden = true));
  $("#cals-voile").addEventListener("click", (e) => { if (e.target.id === "cals-voile") e.target.hidden = true; });

  // Éditeur d'événement
  $("#ev-repetition").innerHTML = Object.entries(REPETITIONS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  $("#ev-calendrier").innerHTML = Object.entries(CALENDRIERS).map(([k, v]) => `<option value="${k}">● ${esc(v.nom)}</option>`).join("");
  function majRappels() {
    const journee = $("#ev-journee").checked, val = $("#ev-rappel").value;
    $("#ev-rappel").innerHTML = RAPPELS.filter((r) => !journee || ["", "0", "1440", "2880", "10080"].includes(r[0]))
      .map((r) => `<option value="${r[0]}">${esc(journee && r[2] ? r[2] : r[1])}</option>`).join("");
    if ([...$("#ev-rappel").options].some((o) => o.value === val)) $("#ev-rappel").value = val;
  }
  function majChampsEv() {
    const j = $("#ev-journee").checked;
    $("#ev-debut-h").hidden = $("#ev-fin-h").hidden = j;
    $("#ev-bloc-rep-fin").hidden = $("#ev-repetition").value === "aucune";
    $("#ev-calendrier").style.color = couleurEv({ calendrier: $("#ev-calendrier").value });
    majRappels();
  }
  $("#ev-journee").addEventListener("change", majChampsEv);
  $("#ev-repetition").addEventListener("change", majChampsEv);
  $("#ev-calendrier").addEventListener("change", majChampsEv);
  // La fin suit le début quand on déplace le début (même durée), comme dans Calendrier
  let dureeEv = 3600000;
  const lireDebut = () => new Date(`${$("#ev-debut-d").value}T${$("#ev-journee").checked ? "00:00" : $("#ev-debut-h").value || "00:00"}`);
  const lireFin = () => new Date(`${$("#ev-fin-d").value}T${$("#ev-journee").checked ? "00:00" : $("#ev-fin-h").value || "00:00"}`);
  ["#ev-debut-d", "#ev-debut-h"].forEach((id) => $(id).addEventListener("change", () => {
    const d = lireDebut(); if (isNaN(d)) return;
    const f = new Date(d.getTime() + dureeEv);
    $("#ev-fin-d").value = isoLoc(f); $("#ev-fin-h").value = hhmm(f);
  }));
  ["#ev-fin-d", "#ev-fin-h"].forEach((id) => $(id).addEventListener("change", () => { const x = lireFin() - lireDebut(); if (x >= 0) dureeEv = x; }));

  function editerEvenement(ev, defaut = {}) {
    cal.edition = ev || null;
    $("#ev-entete").textContent = ev ? "Modifier l'événement" : "Nouvel événement";
    $("#ev-ok").textContent = ev ? "OK" : "Ajouter";
    $("#ev-supprimer").hidden = !ev;
    $("#ev-supprimer").textContent = ev && ev.repetition !== "aucune" ? "Supprimer toute la série" : "Supprimer l'événement";
    $("#ev-aide").textContent = ev && ev.repetition !== "aucune"
      ? "Événement répété : les changements s'appliquent à toute la série. Privé : vos collègues ne voient jamais vos événements."
      : "Privé : vos collègues ne voient jamais vos événements, seulement votre rotation.";
    let debut, fin;
    if (ev) { debut = new Date(ev.debut); fin = new Date(ev.fin); if (ev.journee) fin = new Date(fin.getTime() - MS_JOUR); }
    else {
      const iso = defaut.iso || aujourdhuiISO();
      let h = defaut.heure;
      if (!h) { const n = new Date(); h = `${String(Math.min(23, n.getHours() + 1)).padStart(2, "0")}:00`; }
      debut = new Date(`${iso}T${h}`); fin = new Date(debut.getTime() + 3600000);
    }
    $("#ev-titre").value = ev ? ev.titre : "";
    $("#ev-lieu").value = ev ? ev.lieu || "" : "";
    $("#ev-journee").checked = ev ? ev.journee : false;
    $("#ev-debut-d").value = isoLoc(debut); $("#ev-debut-h").value = hhmm(debut);
    $("#ev-fin-d").value = isoLoc(fin); $("#ev-fin-h").value = hhmm(fin);
    dureeEv = Math.max(0, fin - debut) || 3600000;
    $("#ev-repetition").value = ev ? ev.repetition : "aucune";
    $("#ev-rep-fin").value = ev && ev.repetition_fin ? ev.repetition_fin : "";
    $("#ev-calendrier").value = ev ? ev.calendrier : (lireLocal("pm-cal-dernier", "perso"));
    majChampsEv();
    $("#ev-rappel").value = ev ? (ev.rappel_min == null ? "" : String(ev.rappel_min)) : "";
    $("#ev-notes").value = ev ? ev.notes || "" : "";
    $("#ev-supprimer").dataset.arme = "";
    $("#ev-voile").hidden = false;
    if (!ev) setTimeout(() => $("#ev-titre").focus(), 250);
  }
  const fermerEv = () => { $("#ev-voile").hidden = true; cal.edition = null; };
  $("#ev-annuler").addEventListener("click", fermerEv);
  $("#ev-voile").addEventListener("click", (e) => { if (e.target.id === "ev-voile") fermerEv(); });
  $("#ev-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const titre = $("#ev-titre").value.trim();
    if (!titre) { $("#ev-titre").focus(); return toast("Donnez un titre à l'événement"); }
    const journee = $("#ev-journee").checked;
    let debut = lireDebut(), fin = lireFin();
    if (isNaN(debut) || isNaN(fin)) return toast("Choisissez la date de début et de fin");
    if (journee) fin = new Date(minuit(isoLoc(fin)).getTime() + MS_JOUR); // fin exclusive : lendemain à minuit
    if (fin < debut) return toast("La fin doit être après le début");
    const rep = $("#ev-repetition").value;
    const donnees = {
      titre, lieu: $("#ev-lieu").value.trim() || null, notes: $("#ev-notes").value.trim() || null,
      debut: debut.toISOString(), fin: fin.toISOString(), journee, calendrier: $("#ev-calendrier").value,
      repetition: rep, repetition_fin: rep !== "aucune" && $("#ev-rep-fin").value ? $("#ev-rep-fin").value : null,
      rappel_min: $("#ev-rappel").value === "" ? null : Number($("#ev-rappel").value), modifie_le: new Date().toISOString(),
    };
    const btn = $("#ev-ok"); btn.disabled = true;
    const req = cal.edition ? sb.from("evenements").update(donnees).eq("id", cal.edition.id).select().single() : sb.from("evenements").insert(donnees).select().single();
    const { data, error } = await req;
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    if (cal.edition) cal.evs = cal.evs.map((x) => (x.id === data.id ? data : x)); else cal.evs.push(data);
    ecrireLocal("pm-cal-dernier", donnees.calendrier);
    const nouveau = !cal.edition;
    fermerEv();
    if (nouveau) cal.sel = isoLoc(debut);
    rendreCalendrier();
    toast(nouveau ? (donnees.rappel_min != null ? "Événement ajouté, avec rappel" : "Événement ajouté") : "Événement modifié");
    if (donnees.rappel_min != null && !(await verifierAbonnementSilencieux())) setTimeout(() => toast("Activez les notifications dans Réglages pour recevoir le rappel"), 2600);
  });
  $("#ev-supprimer").addEventListener("click", async () => {
    const b = $("#ev-supprimer");
    if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Toucher encore pour confirmer"; b.classList.add("plein"); return; }
    b.classList.remove("plein");
    const ev = cal.edition; if (!ev) return;
    const { error } = await sb.from("evenements").delete().eq("id", ev.id);
    if (error) return toast(traduireErreur(error));
    cal.evs = cal.evs.filter((x) => x.id !== ev.id);
    fermerEv(); rendreCalendrier(); toast("Événement supprimé");
  });
  async function verifierAbonnementSilencieux() {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
      const reg = await navigator.serviceWorker.getRegistration();
      return !!(reg && (await reg.pushManager.getSubscription()));
    } catch { return false; }
  }


  /* ---------------- Calendrier du conjoint·e (2e calendrier, privé) ---------------- */
  // Nommer ses calendriers : « Mon horaire » et le 2e calendrier (ex. « Julie », « Horaire d'été »)
  $("#hr-renommer").addEventListener("click", () => {
    if (!hr.conj) return;
    $("#hr-nom-moi").value = hr.conj.nomMoi || ""; $("#hr-nom-conj").value = hr.conj.nom === "Conjoint·e" ? "" : hr.conj.nom;
    $("#hr-noms").hidden = false; $("#hr-renommer").hidden = true; $("#hr-nom-moi").focus();
  });
  $("#hr-noms-annuler").addEventListener("click", () => { $("#hr-noms").hidden = true; rendreHoraire(); });
  $("#hr-noms-ok").addEventListener("click", async () => {
    if (!hr.conj) return;
    hr.conj.nomMoi = $("#hr-nom-moi").value.trim().slice(0, 30);
    hr.conj.nom = $("#hr-nom-conj").value.trim().slice(0, 30) || "Conjoint·e";
    try { await sauverHoraire(); toast("Noms enregistrés"); } catch (err) { toast(traduireErreur(err)); }
    if ($("#rg-conjoint-nom")) $("#rg-conjoint-nom").value = hr.conj.nom;
    $("#hr-noms").hidden = true; rendreHoraire();
  });
  $$("[data-cible]").forEach((b) => b.addEventListener("click", () => {
    hr.cible = b.dataset.cible === "conjoint" && hr.conj ? "conjoint" : "moi";
    hr.vue = null; $("#hr-qui").value = ""; $("#hr-form").hidden = true;
    rendreHoraire();
  }));

  /* ---------------- Statistiques d'heures et rapport de temps supplémentaire ---------------- */
  const stats = { mode: "mois", a: new Date().getFullYear(), m: new Date().getMonth(), paie: 0, contexte: "horaire" };
  const fmtH = (h) => { const t = Math.round(h * 60); return `${Math.floor(t / 60)} h${t % 60 ? " " + String(t % 60).padStart(2, "0") : ""}`; };
  function calculerMois(a, m, src) {
    const r = { jours: {}, heures: 0, ts: 0, travailles: 0, lignesTS: [], tsEq: 0, tsVal: 0, valPaie: 0, eqBanque: 0, valBanque: 0, hPaie: 0, hBanque: 0 };
    const compter = (pris, d, maj, iso, o, comme) => {
      if (pris === "banque") r.hBanque += d; else r.hPaie += d;
      if (!paie) return;
      const t = eqTS(d, maj, o), v = t.eq * tauxTSJour(iso, comme, paie);
      r.tsEq += t.eq; r.tsVal += v; r.indemnites = (r.indemnites || 0) + t.indemnite;
      if (pris === "banque") { r.eqBanque += t.eq; r.valBanque += v; } else r.valPaie += v;
    };
    const paie = paieActive() ? etat.paie : null;
    const n = new Date(a, m + 1, 0).getDate();
    for (let j = 1; j <= n; j++) {
      const iso = `${a}-${String(m + 1).padStart(2, "0")}-${String(j).padStart(2, "0")}`;
      const q = quartDu(iso, src);
      if (!q.code) continue;
      r.jours[q.code] = (r.jours[q.code] || 0) + 1;
      if (q.code !== "X") for (const t of q.tsps) {
        const d = dureeH([t.debut, t.fin]), maj = +t.maj || 1.5, ex = (src.exceptions || {})[iso] || {};
        const pris = t.pris === "banque" ? "banque" : "paie";
        r.ts += d; r.lignesTS.push({ iso, h: [t.debut, t.fin], d, note: [`${t.moment === "avant" ? "Avant" : t.moment === "plus" ? "En plus du" : "Après"} le quart ${QUARTS[q.code] ? QUARTS[q.code].nom.toLowerCase() : q.code}`, pris === "banque" ? "compensé en banque" : "payé", q.note].filter(Boolean).join(" · "), ts: ex.ts || {}, maj, pris, o: { rappel: t.rappel, adjacent: !t.rappel } });
        const comme = commeTS(t, "agent"); r.lignesTS[r.lignesTS.length - 1].comme = comme;
        compter(pris, d, maj, iso, { rappel: t.rappel, adjacent: !t.rappel }, comme);
      }
      if (["J", "S", "N"].includes(q.code) && ((src.exceptions || {})[iso] || {}).repasNP) {
        const hrp = paie ? heuresRepasNonPris() : 1;
        r.ts += hrp; r.lignesTS.push({ iso, h: null, d: hrp, note: "Repas ou repos non pris (12.06)", ts: {}, maj: 1.5, pris: "paie", repasNP: true, o: {} });
        r.lignesTS[r.lignesTS.length - 1].comme = "sergent";
        compter("paie", hrp, 1.5, iso, {}, "sergent");
      }
      if (!["J", "S", "N", "X"].includes(q.code)) continue;
      const h = heuresJour(q.code, iso, src), d = dureeH(h);
      r.travailles++; r.heures += d;
      if (q.code === "X") {
        const ex = (src.exceptions || {})[iso] || {}, maj = +ex.maj || 1.5;
        const pris = ex.pris === "banque" ? "banque" : "paie";
        r.ts += d; r.lignesTS.push({ iso, h, d, note: [pris === "banque" ? "Compensé en banque" : "Payé", q.note].filter(Boolean).join(" · "), ts: ex.ts || {}, maj, pris, o: { rappel: ex.rappel } });
        const comme = commeTS(ex, "agent"); r.lignesTS[r.lignesTS.length - 1].comme = comme;
        compter(pris, d, maj, iso, { rappel: ex.rappel }, comme);
      }
    }
    for (const [iso, e] of Object.entries(src.exceptions || {})) { // formations avec détails, pour le rapport
      if (e.type === "F" && e.ts && iso.startsWith(`${a}-${String(m + 1).padStart(2, "0")}`)) r.lignesTS.push({ iso, h: e.debut ? [e.debut, e.fin] : null, d: e.debut ? dureeH([e.debut, e.fin]) : 0, note: e.note, ts: e.ts, formation: true });
    }
    r.lignesTS.sort((x, y) => x.iso.localeCompare(y.iso));
    return r;
  }
  /* ---------------- Rémunération Sûreté du Québec (contrat de travail APPQ 2022-2028, annexe T et art. 11 et 12) ---------------- */
  // Échelles en vigueur depuis la révision de la classification (1er janvier 2025). Taux annuels en $.
  const DATES_ECHELLE_SQ = ["2025-01-01", "2025-04-01", "2026-04-01", "2027-04-01"];
  const EMPLOIS_SQ = {
    agent: { nom: "Agent", echelons: [
      { mois: 0, libelle: "Entrée", taux: [55000, 56100, 57222, 59225] },
      { mois: 6, libelle: "6 mois", taux: [56757, 57892, 59050, 61117] },
      { mois: 12, libelle: "12 mois", taux: [60305, 61511, 62741, 64937] },
      { mois: 18, libelle: "18 mois", taux: [64070, 65351, 66658, 68991] },
      { mois: 24, libelle: "24 mois", taux: [68081, 69443, 70832, 73311] },
      { mois: 30, libelle: "30 mois", taux: [72331, 73778, 75254, 77888] },
      { mois: 36, libelle: "36 mois", taux: [78391, 79959, 81558, 84413] },
      { mois: 48, libelle: "48 mois", taux: [85442, 87151, 88894, 92005] },
      { mois: 60, libelle: "60 mois", taux: [93138, 95001, 96901, 100293] }] },
    agent_specialiste: { nom: "Agent spécialiste", echelons: [{ mois: 0, libelle: "Taux unique", taux: [102452, 104501, 106591, 110322] }] },
    sergent_gestionnaire: { nom: "Sergent gestionnaire", echelons: [{ mois: 0, libelle: "Taux unique", taux: [107109, 109251, 111436, 115337] }] },
    sergent_enqueteur: { nom: "Sergent enquêteur", echelons: [{ mois: 0, libelle: "Taux unique", taux: [108040, 110201, 112405, 116340] }] },
    sergent_gestionnaire_enquete: { nom: "Sergent gestionnaire enquête", echelons: [{ mois: 0, libelle: "Taux unique", taux: [108040, 110201, 112405, 116340] }] },
    // Annexe B : superviseur de relève MRC et autoroute (fonctions 113 et 173) = classe sergent gestionnaire,
    // avec l'ajustement de supervision de relève de 2,5 % (11.13 b), réputé faire partie du traitement régulier (11.18 a)
    sergent_superviseur_releve: { nom: "Sergent superviseur de relève", echelons: [{ mois: 0, libelle: "Taux unique", taux: [107109, 109251, 111436, 115337] }], ajustement: 2.5 },
    sergent_responsable: { nom: "Sergent responsable d'unité", echelons: [{ mois: 0, libelle: "Taux unique", taux: [118751, 121126, 123549, 127874] }] },
  };
  // Art. 11.09 : majoration selon les années d'ancienneté
  const ANCIENNETE_SQ = [[21, 11], [14, 9], [10, 7], [6, 6]];
  // Art. 11.17 : reconnaissance du niveau de service 6 (Loi sur la police)
  const NIVEAU6_SQ = [["2026-04-01", 6], ["2025-04-01", 5], ["2024-04-01", 3.5], ["2023-04-01", 2], ["2022-04-01", 1]];
  function moisEntre(a, b) { // mois complets entre deux dates ISO
    const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number);
    return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  }
  function salaireSQ(paie, iso = aujourdhuiISO()) {
    if (!paie || !paie.date_entree || !paie.emploi || !EMPLOIS_SQ[paie.emploi]) return null;
    const emploi = EMPLOIS_SQ[paie.emploi];
    let k = 0; DATES_ECHELLE_SQ.forEach((d, i) => { if (iso >= d) k = i; });
    const mois = Math.max(0, moisEntre(paie.date_entree, iso));
    const ech = [...emploi.echelons].reverse().find((e) => mois >= e.mois) || emploi.echelons[0];
    const base = ech.taux[k];
    const ans = mois / 12;
    const anc = (ANCIENNETE_SQ.find(([a]) => ans >= a) || [0, 0])[1];
    const niv6 = (NIVEAU6_SQ.find(([d]) => iso >= d) || [0, 0])[1];
    const calcule = Math.round(base * (1 + (emploi.ajustement || 0) / 100) * (1 + anc / 100) * (1 + niv6 / 100));
    const annuel = paie.salaire_manuel ? +paie.salaire_manuel : calcule;
    const suivant = emploi.echelons.find((e) => e.mois > mois);
    return { emploi: emploi.nom, echelon: ech.libelle, base, anc, niv6, calcule, annuel, manuel: !!paie.salaire_manuel,
      ans, tauxTS: annuel / 2000, tauxRegulier: annuel / 2080, dateTaux: DATES_ECHELLE_SQ[k], prochainEchelon: suivant ? suivant.libelle : null };
  }
  // Taux annuel minimum d'un emploi à une date (17.04), avec l'ajustement du niveau de service 6 (11.17)
  function tauxMinimumEmploi(emploi, iso) {
    const e = EMPLOIS_SQ[emploi]; if (!e) return 0;
    let k = 0; DATES_ECHELLE_SQ.forEach((d, i) => { if (iso >= d) k = i; });
    const niv6 = (NIVEAU6_SQ.find(([d]) => iso >= d) || [0, 0])[1];
    return e.echelons[0].taux[k] * (1 + (e.ajustement || 0) / 100) * (1 + niv6 / 100);
  }
  // 17.04 b) : remplacement d'un superviseur de relève (17.01 e) de moins de 4 jours = traitement d'un chef d'équipe de patrouille.
  // Annexe B : chef d'équipe patrouille (fonction 069) = classe agent, avec l'ajustement de supervision de 5 % (11.13).
  function tauxChefEquipe(paie, iso) {
    const agent = salaireSQ({ ...paie, emploi: "agent", salaire_manuel: null }, iso);
    return agent ? agent.base * 1.05 * (1 + (NIVEAU6_SQ.find(([d]) => iso >= d) || [0, 0])[1] / 100) : 0;
  }
  // Désignation en remplacement temporaire ou prêt (art. 17), inscrite dans Réglages › Paie : vaut pour chaque jour travaillé de la période
  function designationDu(iso, paie = etat.paie) {
    if (!paie || !paie.rempl_emploi || !EMPLOIS_SQ[paie.rempl_emploi] || !paie.rempl_debut) return null;
    return iso >= paie.rempl_debut && (!paie.rempl_fin || iso <= paie.rempl_fin) ? paie.rempl_emploi : null;
  }
  // 17.04 d) et 17.05 : remplacement de plus de 30 jours, le temps supplémentaire se calcule sur le traitement de l'emploi occupé
  function designationPlus30(iso, paie = etat.paie) {
    if (!designationDu(iso, paie)) return false;
    return paie.rempl_fin ? moisJours(paie.rempl_debut, paie.rempl_fin) + 1 > 30 : moisJours(paie.rempl_debut, iso) >= 30;
  }
  // TS pendant une désignation de plus de 30 jours (17.04 d) : au traitement de l'emploi remplacé seulement s'il est fait dans cet emploi.
  // Par défaut, le TS est calculé sur le salaire de son propre emploi; le membre choisit « Fait comme… » seulement s'il l'a fait dans l'emploi remplacé.
  const commeTS = (e, defaut) => (e && (e.comme === "agent" || e.comme === "sergent") ? e.comme : defaut);
  function tauxTSJour(iso, comme, paie = etat.paie) {
    const s = salaireSQ(paie, iso); if (!s) return 0;
    if (comme === "sergent" && designationPlus30(iso, paie)) return Math.max(s.tauxTS, tauxMinimumEmploi(designationDu(iso, paie), iso) * (1 + (s.anc || 0) / 100) / 2000);
    return s.tauxTS;
  }
  const moisJours = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000);
  // Durée d'un remplacement : jours travaillés consécutifs marqués pour le même emploi (les congés entre deux ne l'interrompent pas)
  function joursRemplacement(iso, emploi, src) {
    const ex = src.exceptions || {};
    const travaille = (d) => ["J", "S", "N"].includes(quartDu(d, src).code);
    // Désignation inscrite : durée prévue de la désignation (sans date de fin : 4 jours et plus)
    if (!(ex[iso] || {}).remplace && designationDu(iso) === emploi) {
      const p = etat.paie;
      if (!p.rempl_fin) return 99;
      let n = 0; for (let d = p.rempl_debut; d <= p.rempl_fin && n < 99; d = isoPlus(d, 1)) if (travaille(d)) n++;
      return n;
    }
    let n = 0;
    for (const sens of [-1, 1]) {
      for (let i = sens === -1 ? 0 : 1; Math.abs(i) <= 60; i += sens) {
        const d = isoPlus(iso, i);
        if (!travaille(d)) continue;
        if ((ex[d] || {}).remplace !== emploi) break;
        n++;
      }
    }
    return n;
  }
  // Art. 12.09 : 1 à 14 min ne comptent pas, 15 à 44 min = ½ h, 45 min et plus = 1 h
  const arrondiTS = (h) => { const t = Math.round(h * 60), r = t % 60; return Math.floor(t / 60) + (r >= 45 ? 1 : r >= 15 ? 0.5 : 0); };
  // Valeur d'une période de temps supplémentaire selon l'art. 12 : arrondi (12.09), heure de repas (12.08),
  // minimums de rappel (12.03, 12.04, annexe I 2.1) et indemnité de 6 $ par 4 h (12.08). eq = heures × taux à payer.
  const RAPPELS_TS = {
    hors: { nom: "Rappel en dehors de mon quart", min: 3 * 1.5, aide: "Minimum 3 h à temps et demi (12.03)" },
    hebdo12: { nom: "Rappel sur un congé hebdomadaire (horaire 12 h)", min: 4 * 1.5, aide: "Minimum 4 h à temps et demi (annexe I, 2.1 b)" },
    vacances: { nom: "Rappel pendant mes vacances ou un férié", min: null, aide: "Minimum 9 h (12 h sur l'horaire de 12 h) au taux régulier (12.04 b); heures travaillées à temps double (12.02)" },
    "cour-annulee": { nom: "Assignation à la cour annulée pendant mon congé", min: 3, aide: "Indemnité de 3 h au taux régulier (12.03)" },
  };
  function eqTS(d, maj, o = {}) {
    const h = arrondiTS(d);
    let eq = h * maj, repasH = 0;
    if (o.rappel !== "cour-annulee" && h > 4) { repasH = h >= 12 ? 1.5 : 1; eq += repasH * maj; } // 12.08 : heure de repas (+ 30 min de repos sur 12 h)
    const r = RAPPELS_TS[o.rappel];
    const minimum = r ? (r.min !== null ? r.min : (typeHoraireSQ() === "12" ? 12 : 9)) : 0;
    const total = Math.max(eq, minimum);
    const indemnite = o.adjacent && h >= 4 ? Math.floor(h / 4) * 6 : 0; // 12.08 : 6 $ par 4 h avant ou après le quart
    return { h, eq: total, repasH, minimum: total > eq ? minimum : 0, indemnite };
  }
  // Repas ou repos non pris pendant le quart (12.06) : payé à temps et demi
  const heuresRepasNonPris = () => (typeHoraireSQ() === "12" ? 1.5 : 1);
  async function chargerPaie(forcer) {
    if (!estSQ()) { etat.paie = null; return null; }
    if (etat.paie !== undefined && !forcer) return etat.paie;
    const { data } = await sb.from("paie_sq").select("date_entree, emploi, salaire_manuel, retenues, banques, rempl_emploi, rempl_debut, rempl_fin").eq("user_id", etat.profil.id).maybeSingle();
    etat.paie = data || null;
    return etat.paie;
  }
  const paieActive = () => estSQ() && affichee() === hr && etat.paie && salaireSQ(etat.paie);

  /* ---------------- Paie aux deux semaines (SQ) : traitement, primes (art. 16), temps supp., retenues et impôts 2026 ---------------- */
  const PAIE_ANCRE = "2026-10-29";
  // Allocations annuelles d'isolement, d'éloignement et de rétention (art. 18), versées sur la paie (18.20)
  const ALLOCATIONS_SQ = {
    "": { nom: "Aucune allocation régionale" },
    isoleA: { nom: "Poste isolé, catégorie A (Kuujjuaq, Schefferville) : 23 753 $ par an", an: 23753 },
    isoleB: { nom: "Poste isolé, catégorie B (Blanc-Sablon, Radisson, Fermont) : 19 792 $ par an", an: 19792 },
    eloigneA: { nom: "Poste éloigné, catégorie A (Îles-de-la-Madeleine, Havre-Saint-Pierre)", an: 7155, anCharge: 10730 },
    eloigneB: { nom: "Poste éloigné, catégorie B (Chibougamau, Matagami, Ville-Marie, Témiscaming, Lebel-sur-Quévillon)", an: 6074, anCharge: 8682 },
    retention: { nom: "Sept-Îles ou Port-Cartier : 8 % du traitement (18.14)", pct: 8 },
  }; // un jeudi de paie (art. 20.01 : paie tous les deux jeudis)
  const FISC_2026 = {
    fed: { paliers: [[58523, 0.14], [117045, 0.205], [181440, 0.26], [258482, 0.29], [Infinity, 0.33]], base: 16452, emploi: 1501, credit: 0.14, abattement: 0.165 },
    qc: { paliers: [[54345, 0.14], [108680, 0.19], [132245, 0.24], [Infinity, 0.2575]], base: 18952, credit: 0.14, travailleur: 1450 },
    rrq: { mga: 74600, exemptionPaie: 134.61, taux: 0.063, tauxBase: 0.053, max: 4479.30, plafond2: 85000, taux2: 0.04, max2: 416 },
    rqap: { taux: 0.0043, max: 442.90 },
    ae: { taux: 0.013, max: 895.70 },
  };
  const isoPlus = (iso, n) => isoDe(jourUTC(iso) + n);
  const FERIES_FIXES = ["01-01", "06-24", "07-01", "12-25", "12-26"];
  function datePaie(k) { // k = 0 : prochaine paie à partir d'aujourd'hui
    const auj = aujourdhuiISO();
    let n = Math.ceil((jourUTC(auj) - jourUTC(PAIE_ANCRE)) / 14);
    const jeudi = isoPlus(PAIE_ANCRE, (n + k) * 14);
    let verse = jeudi; // jour férié : jour ouvrable précédent (art. 20.01)
    while (FERIES_FIXES.includes(verse.slice(5)) || [0, 6].includes(new Date(verse + "T12:00").getDay())) verse = isoPlus(verse, -1);
    return { jeudi, verse };
  }
  // Jours de paie SQ (tous les deux jeudis, devancés si férié) : affichés pour tous les membres SQ, sans réglage pour les retirer
  function estJourPaie(iso) {
    if (!estSQ()) return false;
    const n = Math.floor((jourUTC(iso) - jourUTC(PAIE_ANCRE)) / 14);
    for (const m of [n, n + 1]) {
      let v = isoPlus(PAIE_ANCRE, m * 14);
      while (FERIES_FIXES.includes(v.slice(5)) || [0, 6].includes(new Date(v + "T12:00").getDay())) v = isoPlus(v, -1);
      if (v === iso) return true;
    }
    return false;
  }
  const reglagesPaie = () => ({ decalage: 12, rrmsq: 0, syndicat: 0, assurances: 0, autres: 0, ...((etat.paie && etat.paie.retenues) || {}) });
  // Répartition des minutes d'un quart régulier selon les primes
  function primesQuart(iso, h, sal, ansService) {
    const [a, b] = h.map((t) => { const [x, y] = t.split(":").map(Number); return x * 60 + y; });
    let duree = b - a; if (duree <= 0) duree += 1440;
    const t2080 = sal.annuel / 2080;
    const relève194 = h[0] === "19:00" && h[1] === "04:00", relève164 = h[0] === "16:00" && h[1] === "04:00";
    let nuit = 0, soirZone = 0, fds = 0;
    const jour0 = new Date(iso + "T12:00").getDay();
    for (let m = 0; m < duree; m += 5) {
      const abs = a + m, hd = (abs % 1440) / 60, jour = (jour0 + Math.floor(abs / 1440)) % 7;
      const estNuit = relève194 || (relève164 ? (hd >= 19 || hd < 4) : hd < 7);
      if (estNuit) nuit += 5;
      if (hd >= 19 && !estNuit) soirZone += 5;
      if (jour === 6 || jour === 0) fds += 5;
    }
    // Prime de soir (16.01) : toutes les heures si la moitié ou plus du quart est entre 19 h et minuit
    let enSoir = 0; for (let m = 0; m < duree; m += 5) { const hd = ((a + m) % 1440) / 60; if (hd >= 19) enSoir += 5; }
    const soir = enSoir * 2 >= duree ? duree - nuit : soirZone;
    const pctNuit = ansService >= 10 ? 0.14 : ansService >= 5 ? 0.12 : 0.11;
    return { heures: duree / 60, nuitH: nuit / 60, soirH: Math.max(0, soir) / 60, fdsH: fds / 60,
      nuit: nuit / 60 * t2080 * pctNuit, soir: Math.max(0, soir) / 60 * 0.73, fds: fds / 60 * t2080 * 0.04, pctNuit };
  }
  function impotAnnuel(paliers, revenu) { let impot = 0, bas = 0; for (const [haut, taux] of paliers) { if (revenu <= bas) break; impot += (Math.min(revenu, haut) - bas) * taux; bas = haut; } return impot; }
  function calculPaie(k, avecDetails = true) {
    const paie = etat.paie, src = hr;
    const { jeudi, verse } = datePaie(k);
    const r = reglagesPaie();
    const fin = isoPlus(jeudi, -r.decalage), debut = isoPlus(fin, -13);
    const sal = salaireSQ(paie, jeudi);
    const base = sal.annuel / 26;
    const jours = [];
    let prNuit = 0, prSoir = 0, prFds = 0, tsVal = 0, tsH = 0, tsBanque = 0, regTrav = 0, regPrevus = 0, retenueST = 0, hST = 0, indemRepas = 0;
    let dispoVal = 0, remplVal = 0, repasNuit = 0, habitVal = 0;
    const autreRegime = new Set();
    for (let i = 0; i < 14; i++) {
      const iso = isoPlus(debut, i), q = quartDu(iso, src);
      const salJ = salaireSQ(paie, iso), ans = Math.max(0, moisEntre(paie.date_entree, iso)) / 12;
      const prevuTravail = ["J", "S", "N"].includes(q.prevu);
      if (prevuTravail) regPrevus++;
      const ligne = { iso, code: q.code, prevu: q.prevu, note: q.note };
      if (["J", "S", "N"].includes(q.code)) {
        const h = heuresJour(q.code, iso, src);
        if (h) { const pq = primesQuart(iso, h, salJ, ans); prNuit += pq.nuit; prSoir += pq.soir; prFds += pq.fds; ligne.h = h; ligne.primes = pq.nuit + pq.soir + pq.fds; ligne.detail = pq; regTrav++; }
      } else if (q.code === "X") {
        const ex = (src.exceptions || {})[iso] || {}, h = heuresJour("X", iso, src) || (ex.debut ? [ex.debut, ex.fin] : null);
        const maj = +ex.maj || 1.5, t = eqTS(h ? dureeH(h) : 0, maj, { rappel: ex.rappel }), d = t.h;
        ligne.h = h; ligne.maj = maj; ligne.rappel = ex.rappel; ligne.minimum = t.minimum; ligne.repasH = t.repasH;
        if (ex.pris === "banque") { tsBanque += t.eq; ligne.banque = t.eq; }
        else { const tx = tauxTSJour(iso, commeTS(ex, "agent"), paie); tsH += d; tsVal += t.eq * tx; ligne.ts = t.eq * tx; }
      } else if (prevuTravail && q.code && q.code !== q.prevu) {
        const h = heuresJour(q.prevu, iso, src);
        if (h) { const pq = primesQuart(iso, h, salJ, ans); ligne.perdu = pq.nuit + pq.soir + pq.fds; ligne.hPrevu = h; }
      }
      // Absences sans traitement (art. 25, 26, 33) et congés payés par d'autres régimes (RQAP, CNESST)
      const rangO = q.code === "O" ? Object.entries(src.exceptions || {}).filter(([k, e]) => e.type === "O" && k.slice(0, 4) === iso.slice(0, 4) && k <= iso).length : 0;
      const sansTraitement = q.code === "U" || (q.code === "P" && NON_PAYES_P.includes(q.motifCle)) || (q.code === "O" && rangO > 2);
      if (sansTraitement && prevuTravail) {
        const hp = heuresJour(q.prevu, iso, src);
        if (hp) { const m = dureeH(hp) * salJ.annuel / 2080; retenueST += m; hST += dureeH(hp); ligne.sansTraitement = m; }
      }
      if ((q.code === "P" && RQAP_P.includes(q.motifCle)) || q.code === "A") autreRegime.add(q.code === "A" ? "CNESST (accident de travail)" : "RQAP et indemnité de la Sûreté (art. 33)");
      if (q.code !== "X") for (const p of q.tsps) {
        const maj = +p.maj || 1.5, t = eqTS(dureeH([p.debut, p.fin]), maj, { rappel: p.rappel, adjacent: !p.rappel }), d = t.h, v = t.eq * tauxTSJour(iso, commeTS(p, "agent"), paie);
        ligne.tspMaj = maj; indemRepas += t.indemnite;
        if (p.pris === "banque") { tsBanque += t.eq; ligne.tspBanque = (ligne.tspBanque || 0) + t.eq; }
        else { tsH += d; tsVal += v; ligne.tsp = (ligne.tsp || 0) + v; }
      }
      const exJ = (src.exceptions || {})[iso] || {};
      const remplJ = exJ.remplace || designationDu(iso, paie);
      // Disponibilité de service (art. 13) : 1 h payée par 4 h (domicile), 3 h (hébergement) ou 8 h (régulière, annexe V)
      if (exJ.dispo && +exJ.dispo.h > 0) { const ratio = { domicile: 4, hebergement: 3, reguliere: 8 }[exJ.dispo.type] || 4; const v = +exJ.dispo.h / ratio * salJ.annuel / 2080; dispoVal += v; ligne.dispo = v; }
      // Remplacement temporaire d'un emploi supérieur (17.04) : taux minimum de l'emploi remplacé
      // Les ajustements reliés à l'ancienneté (11.09) s'appliquent sur ce traitement.
      if (remplJ && ["J", "S", "N"].includes(q.code) && EMPLOIS_SQ[remplJ]) {
        const hR = heuresJour(q.code, iso, src);
        const court = remplJ === "sergent_superviseur_releve" && joursRemplacement(iso, remplJ, src) < 4;
        const minAn = (court ? tauxChefEquipe(paie, iso) : tauxMinimumEmploi(remplJ, iso)) * (1 + (salJ.anc || 0) / 100);
        const v = hR ? Math.max(0, (minAn - salJ.annuel) / 2080 * dureeH(hR)) : 0;
        if (v) { remplVal += v; ligne.remplacement = v; ligne.remplCourt = court; ligne.designation = !exJ.remplace; }
      }
      // Repas de nuit (21.07) et allocation vestimentaire (19.01) pour chaque relève travaillée
      if (["J", "S", "N"].includes(q.code)) {
        const hR = heuresJour(q.code, iso, src);
        if (hR && r.repasNuit !== false) { const deb = hR[0], douze = dureeH(hR) >= 11.5; if (deb >= "19:00" || deb <= "01:00" || (douze && deb === "16:00")) { repasNuit += 30.5; ligne.repasNuit = 30.5; } }
        if (r.habit === "ville") habitVal += 9.1; else if (r.habit === "civil") habitVal += 7.3;
      }
      if (exJ.repasNP && ["J", "S", "N"].includes(q.code)) { const v = heuresRepasNonPris() * 1.5 * tauxTSJour(iso, "sergent", paie); tsVal += v; ligne.repasNP = v; }
      jours.push(ligne);
    }
    const primes = prNuit + prSoir + prFds;
    const al = ALLOCATIONS_SQ[r.alloc || ""] || {};
    const allocation = al.pct ? sal.annuel * al.pct / 100 / 26 : (al.an ? ((r.aCharge && al.anCharge) || al.an) / 26 : 0);
    const brut = Math.max(0, base - retenueST) + primes + tsVal + indemRepas + dispoVal + remplVal + allocation + habitVal;
    const rotation = sal.annuel * 0.018 / 26 * (regPrevus ? Math.min(1, regTrav / regPrevus) : 0); // 16.04 : versée au REER collectif
    return { k, jeudi, verse, debut, fin, sal, base, prNuit, prSoir, prFds, primes, tsVal, tsH, tsBanque, brut, rotation, jours, r, retenueST, hST, indemRepas, dispoVal, remplVal, allocation, allocNom: al.nom, habitVal, repasNuit, autreRegime: [...autreRegime] };
  }
  function retenuesPaie(p) {
    const F = FISC_2026, an = p.verse.slice(0, 4);
    // Cumuls de l'année avant cette paie (pour les maximums RRQ, AE, RQAP)
    let cumul = 0;
    for (let k = -1; k > -30; k--) { const q = calculPaie(k + p.k, false); if (q.verse.slice(0, 4) !== an) break; cumul += q.brut; }
    const assurable = (max, taux, montant) => Math.max(0, Math.min(montant * taux, max - Math.min(max, cumul * taux)));
    const rrqCumul = Math.max(0, Math.min(cumul, F.rrq.mga) - 3500 * Math.min(1, cumul / F.rrq.mga)) * F.rrq.taux;
    const rrq = Math.max(0, Math.min((Math.max(0, Math.min(p.brut, Math.max(0, F.rrq.mga - cumul))) - F.rrq.exemptionPaie) * F.rrq.taux, F.rrq.max - rrqCumul));
    const rrq2 = Math.max(0, Math.min(Math.max(0, Math.min(cumul + p.brut, F.rrq.plafond2) - Math.max(cumul, F.rrq.mga)) * F.rrq.taux2, F.rrq.max2));
    const ae = assurable(F.ae.max, F.ae.taux, p.brut), rqap = assurable(F.rqap.max, F.rqap.taux, p.brut);
    const r = p.r, deductible = (+r.rrmsq || 0) + (+r.syndicat || 0);
    // Impôts retenus : revenu annualisé (paie × 26), méthode simplifiée
    const partieSupp = rrq * ((F.rrq.taux - F.rrq.tauxBase) / F.rrq.taux) + rrq2;
    const A = Math.max(0, (p.brut - deductible - partieSupp) * 26);
    const creditsFed = F.fed.credit * (F.fed.base + F.fed.emploi + (rrq - rrq * ((F.rrq.taux - F.rrq.tauxBase) / F.rrq.taux) + ae + rqap) * 26);
    const fed = Math.max(0, impotAnnuel(F.fed.paliers, A) - creditsFed) * (1 - F.fed.abattement) / 26;
    const qc = Math.max(0, impotAnnuel(F.qc.paliers, Math.max(0, A - Math.min(F.qc.travailleur, A * 0.06))) - F.qc.credit * F.qc.base) / 26;
    const autres = (+r.rrmsq || 0) + (+r.syndicat || 0) + (+r.assurances || 0) + (+r.autres || 0);
    const total = fed + qc + rrq + rrq2 + ae + rqap + autres;
    return { fed, qc, rrq, rrq2, ae, rqap, autres, total, net: p.brut - total };
  }

  /* ---------------- Mes banques (SQ) : vacances, fériés, maladie, temps supplémentaire (art. 23, annexes C et I, art. 12) ---------------- */
  const VAC_9 = [[32, 288], [30, 279], [28, 270], [25, 252], [23, 243], [21, 234], [20, 225], [19, 207], [17, 198], [14, 189], [10, 180], [6, 171], [1, 162]];
  const VAC_12 = [[32, 315], [30, 303], [28, 291], [25, 267], [23, 255], [21, 243], [20, 231], [19, 219], [17, 207], [14, 195], [10, 186], [6, 177], [1, 168]];
  const reglagesBanques = () => ({ horaire: "auto", vacReport: 0, ferReport: 0, vacSolde: null, ferSolde: null, ts189: null, ts1040: null, ...((etat.paie && etat.paie.banques) || {}) });
  function typeHoraireSQ() {
    const b = reglagesBanques();
    if (b.horaire === "9" || b.horaire === "12") return b.horaire;
    const c = hr.config || {};
    if (c.hybride) return "9";
    const h = (c.heures && c.heures.J) || HEURES_DEFAUT.J;
    return dureeH(h) >= 11.5 ? "12" : "9";
  }
  const anneesEntre = (a, b) => (jourUTC(b) - jourUTC(a)) / 365.25;
  function heuresAbsence(iso) { // heures du quart remplacé (rotation prévue ou heures saisies)
    const q = quartDu(iso, hr);
    const h = heuresJour(["J", "S", "N"].includes(q.prevu) ? q.prevu : "X", iso, hr);
    return h ? dureeH(h) : 0;
  }
  function banquesSQ() {
    const paie = etat.paie, b = reglagesBanques(), type = typeHoraireSQ(), auj = aujourdhuiISO();
    const an = +auj.slice(0, 4), mo = +auj.slice(5, 7);
    const fDebut = `${mo >= 4 ? an : an - 1}-04-01`, fFin = `${mo >= 4 ? an + 1 : an}-03-31`;
    const cDebut = `${an}-01-01`, cFin = `${an}-12-31`;
    const jours = (a, z, f) => { for (let n = jourUTC(a); n <= jourUTC(z); n++) f(isoDe(n)); };
    // Vacances
    const ansAvril = anneesEntre(paie.date_entree, fDebut);
    let droitVac;
    if (paie.date_entree >= fDebut) droitVac = 0;
    else if (ansAvril < 1) droitVac = Math.round(Math.min(1, (jourUTC(fDebut) - jourUTC(paie.date_entree)) / 364) * (type === "12" ? 156 : 144));
    else droitVac = ((type === "12" ? VAC_12 : VAC_9).find(([a]) => ansAvril >= a) || [0, 0])[1];
    const vac = { debut: fDebut, fin: fFin, droit: droitVac, report: Math.min(36, +b.vacReport || 0), pris: 0, prevus: 0, jours: [] };
    jours(fDebut, fFin, (iso) => { const q = quartDu(iso, hr); if (q.code === "V") { const h = heuresAbsence(iso); if (iso <= auj) vac.pris += h; else vac.prevus += h; vac.jours.push({ iso, h, prevu: q.prevu }); } });
    vac.total = vac.droit + vac.report;
    if (b.vacSolde && b.vacSolde.date >= fDebut && b.vacSolde.date <= fFin) {
      let apres = 0, apresFutur = 0; vac.jours.forEach((j) => { if (j.iso > b.vacSolde.date) { if (j.iso <= auj) apres += j.h; else apresFutur += j.h; } });
      vac.depart = b.vacSolde; vac.solde = +b.vacSolde.h - apres; vac.soldeFin = vac.solde - apresFutur;
    } else { vac.solde = vac.total - vac.pris; vac.soldeFin = vac.solde - vac.prevus; }
    // Fériés (année civile)
    let droitFer = type === "12" ? 120 : 81;
    if (paie.date_entree > cDebut) droitFer = paie.date_entree > cFin ? 0 : Math.round((jourUTC(cFin) - jourUTC(paie.date_entree)) / 364 * (type === "12" ? 108 : 72));
    const special = auj >= "2027-04-01" ? (type === "12" ? 12 : 9) : 0;
    const fer = { debut: cDebut, fin: cFin, droit: droitFer, special, report: Math.min(12, +b.ferReport || 0), pris: 0, prevus: 0, jours: [] };
    jours(cDebut, cFin, (iso) => { const q = quartDu(iso, hr); if (q.code === "H") { const h = heuresAbsence(iso); if (iso <= auj) fer.pris += h; else fer.prevus += h; fer.jours.push({ iso, h }); } });
    fer.total = fer.droit + fer.report;
    if (b.ferSolde && b.ferSolde.date >= cDebut && b.ferSolde.date <= cFin) {
      let apres = 0, apresFutur = 0; fer.jours.forEach((j) => { if (j.iso > b.ferSolde.date) { if (j.iso <= auj) apres += j.h; else apresFutur += j.h; } });
      fer.depart = b.ferSolde; fer.solde = +b.ferSolde.h - apres; fer.soldeFin = fer.solde - apresFutur;
    } else { fer.solde = fer.total - fer.pris; fer.soldeFin = fer.solde - fer.prevus; }
    // Maladie (année financière) et avis de certificat médical (annexe C, art. 2)
    const mal = { jours: 0, heures: 0, avis: [] };
    const estM = (iso) => ["M", "L"].includes(quartDu(iso, hr).code);
    const codeDe = (iso) => quartDu(iso, hr).code;
    let adjacentsHebdo = 0;
    const seuil = type === "12" ? 4 : 3;
    jours(fDebut, fFin, (iso) => {
      if (!estM(iso)) return;
      mal.jours++; mal.heures += heuresAbsence(iso);
      if (estM(isoPlus(iso, -1))) return; // début d'une période de maladie seulement
      let fin = iso, n = 1; while (estM(isoPlus(fin, 1))) { fin = isoPlus(fin, 1); n++; }
      const avant = codeDe(isoPlus(iso, -1)), apres = codeDe(isoPlus(fin, 1));
      const periode = n > 1 ? `du ${dateCourte(iso)} au ${dateCourte(fin)}` : `le ${dateCourte(iso)}`;
      if (["V", "H"].includes(avant) || ["V", "H"].includes(apres)) mal.avis.push({ iso, texte: `Maladie ${periode}, collée à des vacances ou à un férié : certificat médical requis (2.06).`, fort: true });
      else if (avant === "C" || apres === "C") {
        adjacentsHebdo++;
        if (n >= seuil) mal.avis.push({ iso, texte: `Maladie ${periode} (${n} jours) collée à un congé : certificat médical requis dès le ${seuil}ᵉ jour (2.07).`, fort: true });
        else if (adjacentsHebdo >= seuil) mal.avis.push({ iso, texte: `Maladie ${periode} : ${adjacentsHebdo}ᵉ fois cette année collée à un congé hebdomadaire, certificat médical requis (2.07).`, fort: true });
      }
      if (n > 3 && !mal.avis.some((a) => a.iso === iso)) mal.avis.push({ iso, texte: `Maladie ${periode} (${n} jours) : certificat médical exigible sur demande (2.04 a).` });
      if (n >= 36) mal.avis.push({ iso, texte: `Absence de ${n} jours : à partir du 36ᵉ jour, votre régime de rotation change (annexe C-1).` });
    });
    // Temps compensé : heures ajoutées à la banque de temps (12.11)
    const tsb = { annee: 0, apresSolde: 0, prevu: 0, utilise: 0, utilisePrevu: 0 };
    jours(fDebut, fFin, (iso) => {
      const e = (hr.exceptions || {})[iso];
      if (!e) return;
      if (e.type === "B") { // congé pris à même la banque de temps : heures du quart remplacé
        const hb = heuresAbsence(iso);
        if (iso <= auj) { tsb.utilise += hb; if (b.ts189 && iso > b.ts189.date) tsb.apresSolde -= hb; } else tsb.utilisePrevu += hb;
        return;
      }
      let eq = 0;
      if (e.type === "X" && e.pris === "banque") { const h = heuresJour("X", iso, hr); eq += eqTS(h ? dureeH(h) : 0, +e.maj || 1.5, { rappel: e.rappel }).eq; }
      if (e.type !== "X") for (const p of [e.tspAvant, e.tsp]) if (p && p.pris === "banque" && p.debut) eq += eqTS(dureeH([p.debut, p.fin]), +p.maj || 1.5, { rappel: p.rappel, adjacent: !p.rappel }).eq;
      if (!eq) return;
      if (iso <= auj) { tsb.annee += eq; if (b.ts189 && iso > b.ts189.date) tsb.apresSolde += eq; } else tsb.prevu += eq;
    });
    tsb.solde = b.ts189 ? +b.ts189.h + tsb.apresSolde : null;
    tsb.soldeFin = tsb.solde === null ? null : tsb.solde + tsb.prevu - tsb.utilisePrevu;
    // Congés D : congés hebdomadaires travaillés accumulés (10.11) et repris (code D); max. 45 h (9 h) ou 60 h (12 h ou hybride) (10.21)
    const cd = { gagne: 0, repris: 0, gagnePrevu: 0, reprisPrevu: 0, max: type === "12" || (hr.config && hr.config.hybride) ? 60 : 45 };
    const depD = b.dSolde && b.dSolde.date ? b.dSolde.date : "0000-00-00";
    for (const [iso, e] of Object.entries(hr.exceptions || {})) {
      if (iso <= depD) continue;
      if (e.gainD && ["J", "S", "N"].includes(e.type)) { const h = heuresJour(e.type, iso, hr); const n = h ? dureeH(h) : 0; if (iso <= auj) cd.gagne += n; else cd.gagnePrevu += n; }
      if (e.type === "D") { const n = heuresAbsence(iso); if (iso <= auj) cd.repris += n; else cd.reprisPrevu += n; }
    }
    cd.solde = (b.dSolde ? +b.dSolde.h : 0) + cd.gagne - cd.repris;
    cd.soldeFin = cd.solde + cd.gagnePrevu - cd.reprisPrevu;
    return { type, vac, fer, mal, b, fDebut, fFin, tsb, cd };
  }
  function barreBanque(utilise, total) {
    const p = total > 0 ? Math.max(0, Math.min(100, utilise / total * 100)) : 0;
    return `<span class="banque-barre"><i style="width:${p.toFixed(1)}%"></i></span>`;
  }
  // Comme les soldes officiels : soldes en jours et heures (1 jour = 9 h, ou 12 h sur l'horaire de 12 heures)
  function fmtJH(h, base) {
    const neg = h < 0, t = Math.round(Math.abs(h) * 60), jour = base * 60;
    const j = Math.floor(t / jour), r = t - j * jour, hh = Math.floor(r / 60), mm = r % 60;
    const txt = [j ? `${j} j` : "", hh || mm || !j ? `${hh} h${mm ? String(mm).padStart(2, "0") : ""}` : ""].filter(Boolean).join(" ");
    return (neg ? "− " : "") + txt;
  }
  function rendreBanquesStats() {
    const el = $("#stats-contenu");
    $("#stats-periode").textContent = "Mes banques";
    if (!etat.paie || !etat.paie.date_entree) {
      el.innerHTML = `<div class="paie-vide"><p>Pour calculer vos banques, indiquez d'abord votre date d'entrée dans <b>Mon compte › Paie et banques</b>.</p><button type="button" class="btn-principal" id="banq-aller">Configurer</button></div>`;
      $("#banq-aller").addEventListener("click", () => { $("#stats-voile").hidden = true; afficherVue("compte"); setTimeout(() => $("#rg-paie-bloc").scrollIntoView({ behavior: "smooth", block: "start" }), 250); });
      return;
    }
    const B = banquesSQ(), { vac, fer, mal, b } = B;
    const base = B.type === "12" ? 12 : 9;
    const jh = (n) => fmtJH(n, base);
    const h = (n) => jh(Math.max(0, n)) + (n < 0 ? " (dépassé de " + jh(-n) + ")" : "");
    const hTotal = (n) => (n < 0 ? `${jh(0)}<small class="banque-depasse">dépassé de ${jh(-n)}</small>` : jh(n)); // le dépassement sur sa propre ligne
    const dc = (iso) => dateCourte(iso, true);
    el.innerHTML = `
      <p class="aide">Soldes en jours et heures, comme vos soldes officiels (1 jour = ${base} h). Horaire ${B.type === "12" ? "de 12 heures (annexe I)" : "de 9 heures ou hybride"}${b.horaire === "auto" ? " · détecté selon votre rotation" : ""}. Les heures prises viennent de votre horaire : chaque V ou H compte les heures du quart qu'il remplace.</p>
      <section class="banque">
        <h4>Vacances <small>${esc(dc(vac.debut))} – ${esc(dc(vac.fin))}</small></h4>
        <div class="banque-chiffre"><b>${h(vac.solde)}</b><span>${vac.depart ? `solde selon votre talon du ${esc(dc(vac.depart.date))}` : "restantes aujourd'hui"}</span></div>
        ${barreBanque(vac.depart ? (+vac.depart.h - vac.solde) : vac.pris, vac.depart ? +vac.depart.h : vac.total)}
        <dl class="vt-detail">
          ${vac.depart ? `<dt>Solde au ${esc(dc(vac.depart.date))} (talon)</dt><dd>${jh(+vac.depart.h)}</dd>` : `<dt>Droit de l'année (23.03${B.type === "12" ? ", annexe I 6.3" : ""})</dt><dd>${jh(vac.droit)}</dd>${vac.report ? `<dt>Reportées de l'an dernier (23.13)</dt><dd>${jh(vac.report)}</dd>` : ""}`}
          <dt>Prises</dt><dd>${jh(vac.pris)}</dd>
          <dt>Prévues à l'horaire</dt><dd>${jh(vac.prevus)}</dd>
          <dt class="total">Restantes au 31 mars</dt><dd class="total">${hTotal(vac.soldeFin)}</dd>
        </dl>
        ${vac.soldeFin > 36 && +vac.fin.slice(0, 4) === +aujourdhuiISO().slice(0, 4) && aujourdhuiISO() >= vac.fin.slice(0, 4) + "-01-15" ? `<p class="banque-avis">Au plus 36 h peuvent être reportées après le 31 mars (23.13). Planifiez le reste avant.</p>` : ""}
      </section>
      <section class="banque">
        <h4>Congés fériés <small>année ${esc(fer.debut.slice(0, 4))}</small></h4>
        <div class="banque-chiffre"><b>${h(fer.solde)}</b><span>${fer.depart ? `solde selon votre talon du ${esc(dc(fer.depart.date))}` : "restantes aujourd'hui"}</span></div>
        ${barreBanque(fer.depart ? (+fer.depart.h - fer.solde) : fer.pris, fer.depart ? +fer.depart.h : fer.total)}
        <dl class="vt-detail">
          ${fer.depart ? `<dt>Solde au ${esc(dc(fer.depart.date))} (talon)</dt><dd>${jh(+fer.depart.h)}</dd>` : `<dt>Droit de l'année (23.17${B.type === "12" ? ", annexe I 7.1" : ""})</dt><dd>${jh(fer.droit)}</dd>${fer.report ? `<dt>Reportées (23.17 c)</dt><dd>${jh(fer.report)}</dd>` : ""}`}
          <dt>Pris</dt><dd>${jh(fer.pris)}</dd>
          <dt>Prévus à l'horaire</dt><dd>${jh(fer.prevus)}</dd>
          <dt class="total">Restants au 31 décembre</dt><dd class="total">${hTotal(fer.soldeFin)}</dd>
        </dl>
        ${fer.special ? `<p class="aide">Congé spécial de ${fer.special} h en plus (23.17 d), à convenir avec la Sûreté.</p>` : `<p class="aide">À partir du 1ᵉʳ avril 2027 : congé spécial de ${B.type === "12" ? 12 : 9} h de plus par année (23.17 d).</p>`}
        ${fer.soldeFin > 12 ? `<p class="banque-avis">Au 31 décembre, au plus 12 h peuvent être reportées ou payées (23.17 c). Il vous en resterait ${jh(fer.soldeFin)}.</p>` : ""}
      </section>
      <section class="banque">
        <h4>Maladie <small>${esc(dc(B.fDebut))} – ${esc(dc(B.fFin))}</small></h4>
        <div class="banque-chiffre"><b>${mal.jours} jour${mal.jours > 1 ? "s" : ""}</b><span>${jh(mal.heures)} · payés à 100 % par la banque collective</span></div>
        <p class="aide">À la SQ, la maladie est payée par la banque collective (annexe C) : aucun solde personnel ne diminue. Avisez au moins 1 heure avant votre quart (2.09). Une déclaration écrite suffit jusqu'à 3 jours (2.03).</p>
        ${mal.avis.length ? `<ul class="banque-avis-liste">${mal.avis.map((a) => `<li class="${a.fort ? "fort" : ""}">${esc(a.texte)}</li>`).join("")}</ul>` : `<p class="aide">Aucun certificat médical à prévoir selon votre horaire.</p>`}
      </section>
      ${(() => {
        // Autres congés de l'année civile (art. 25, 26, 33, annexe C)
        const an = aujourdhuiISO().slice(0, 4), c = {}, motifs = {};
        for (const [iso, e] of Object.entries(hr.exceptions || {})) {
          if (iso.slice(0, 4) !== an || !["E", "O", "P", "U", "D", "A", "Y"].includes(e.type)) continue;
          c[e.type] = (c[e.type] || 0) + 1;
          if (e.motif) motifs[e.type + ":" + e.motif] = (motifs[e.type + ":" + e.motif] || 0) + 1;
        }
        const dem = motifs["E:demenagement"] || 0, o = c.O || 0;
        const lignes = [];
        if (c.E) lignes.push(`<dt>Événements familiaux (25.01)</dt><dd>${c.E} j</dd>`);
        lignes.push(`<dt>Obligations familiales (25.08)</dt><dd>${o} / 10 j</dd>`);
        if (dem) lignes.push(`<dt>Déménagement (25.05)</dt><dd>${dem} / 2 j</dd>`);
        if (c.P) lignes.push(`<dt>Droits parentaux (art. 33)</dt><dd>${c.P} j</dd>`);
        if (c.D) lignes.push(`<dt>Congés D repris</dt><dd>${c.D} j</dd>`);
        if (c.U) lignes.push(`<dt>Sans traitement</dt><dd>${c.U} j</dd>`);
        if (c.A) lignes.push(`<dt>Accident de travail</dt><dd>${c.A} j</dd>`);
        if (c.Y) lignes.push(`<dt>Libération syndicale (art. 8)</dt><dd>${c.Y} j</dd>`);
        const avis = [];
        if (o > 2) avis.push(`Obligations familiales : seules les 2 premières journées de l'année sont payées (25.08). ${o - 2} journée${o - 2 > 1 ? "s" : ""} sans traitement.`);
        if (o > 10) avis.push("Obligations familiales : le maximum est de 10 journées par année (25.08).");
        if (dem > 2) avis.push("Déménagement : au plus 2 jours par année civile (25.05).");
        return `<section class="banque">
        <h4>Autres congés <small>année ${an}</small></h4>
        <dl class="vt-detail">${lignes.join("")}</dl>
        ${avis.map((a) => `<p class="banque-avis">${esc(a)}</p>`).join("")}
        <p class="aide">Dans l'horaire, choisissez le code puis le motif (événement familial, droits parentaux, sans traitement…). L'app applique les règles du contrat et ajuste la paie.</p>
      </section>`;
      })()}
      <section class="banque">
        <h4>Congés D <small>congés hebdomadaires travaillés</small></h4>
        <div class="banque-chiffre"><b>${B.cd.solde < 0 ? "− " + jh(-B.cd.solde) : jh(B.cd.solde)}</b><span>à reprendre · max. ${B.cd.max} h (10.21)</span></div>
        ${barreBanque(B.cd.solde, B.cd.max)}
        <dl class="vt-detail">
          ${b.dSolde ? `<dt>Solde au ${esc(dc(b.dSolde.date))} (talon)</dt><dd>${jh(+b.dSolde.h)}</dd>` : ""}
          <dt>Accumulés</dt><dd>${jh(B.cd.gagne)}</dd>
          <dt>Repris (code D)</dt><dd>${jh(B.cd.repris)}</dd>
          ${B.cd.gagnePrevu || B.cd.reprisPrevu ? `<dt>Après ce qui est prévu à l'horaire</dt><dd>${jh(B.cd.soldeFin)}</dd>` : ""}
        </dl>
        ${B.cd.soldeFin > B.cd.max ? `<p class="banque-avis">Vous dépasseriez le maximum de ${B.cd.max} h de congés hebdomadaires travaillés (10.21).</p>` : ""}
        ${B.cd.solde < 0 ? `<p class="banque-avis">Vous avez repris plus de congés D que vous en avez accumulés.</p>` : ""}
        <p class="aide">Quand vous travaillez un congé hebdomadaire avec l'accord de la Sûreté, cochez « accumuler en congé D » dans la journée. Reprenez-le avec le code D.</p>
      </section>
      <section class="banque">
        <h4>Banques de temps supplémentaire</h4>
        <dl class="vt-detail">
          <dt>Compensé cette année (selon l'horaire)</dt><dd>${fmtH(B.tsb.annee)}</dd>
          ${B.tsb.prevu ? `<dt>Compensé à venir</dt><dd>${fmtH(B.tsb.prevu)}</dd>` : ""}
          <dt>Congés pris en banque (B)</dt><dd>${fmtH(B.tsb.utilise)}</dd>
          ${B.tsb.utilisePrevu ? `<dt>Congés B prévus</dt><dd>${fmtH(B.tsb.utilisePrevu)}</dd>` : ""}
          <dt class="total">Banque régulière (max. 189 h, 12.11)</dt><dd class="total">${B.tsb.solde !== null ? (B.tsb.solde < 0 ? "− " + fmtH(-B.tsb.solde) : fmtH(B.tsb.solde)) : "—"}</dd>
          ${B.tsb.soldeFin !== null && B.tsb.soldeFin !== B.tsb.solde ? `<dt>Après ce qui est prévu à l'horaire</dt><dd>${B.tsb.soldeFin < 0 ? "− " + fmtH(-B.tsb.soldeFin) : fmtH(B.tsb.soldeFin)}</dd>` : ""}
          <dt>Banque de fin de carrière (max. 1 040 h, 12.12)</dt><dd>${b.ts1040 ? fmtH(+b.ts1040.h) : "—"}</dd>
        </dl>
        ${B.tsb.solde !== null ? barreBanque(B.tsb.solde, 189) : `<p class="aide">Inscrivez le solde de votre banque dans Mon compte : l'app y ajoutera ensuite le temps compensé de votre horaire.</p>`}
        ${B.tsb.solde > 189 ? `<p class="banque-avis">Votre banque dépasserait 189 h : l'excédent ne peut pas y être accumulé (12.11).</p>` : ""}
        ${B.tsb.soldeFin !== null && B.tsb.soldeFin < 0 ? `<p class="banque-avis">Vos congés B prévus dépassent le solde de votre banque de temps.</p>` : ""}
        <p class="aide">Pour prendre un congé à même votre banque, mettez la journée en <b>B · Banque de temps</b> dans l'horaire. Minimum d'une demi-journée (12.11).</p>
        <p class="aide">Chaque heure de temps supplémentaire mise en banque vaut 1 h 30 (ou 2 h) (12.11). La banque de 1 040 h est offerte au maximum de l'échelle (12.12).</p>
      </section>
      <button type="button" class="btn-secondaire banque-modifier" data-aller-reglages="rg-soldes-bloc">Modifier mes soldes dans Mon compte</button>
      <p class="aide">Estimation selon le contrat de travail APPQ 2022-2028. Le service continu est compté à partir de votre date d'entrée. Votre talon de paie et votre gestionnaire font foi.</p>`;
    brancherAllerReglages(el);
  }

  // Valeur du temps supplémentaire : taux gardés sur cet appareil seulement
  const tsReglages = (() => { try { return { taux: 0, mult: 1.5, mode: "paie", ...JSON.parse(localStorage.getItem("pm-ts-reglages") || "{}") }; } catch { return { taux: 0, mult: 1.5, mode: "paie" }; } })();
  const dollarsTS = (n) => n.toLocaleString("fr-CA", { style: "currency", currency: "CAD" });
  function htmlCalculTS(heuresTS, libelle, sq) {
    if (sq) {
      const sal = salaireSQ(etat.paie);
      return `<div class="stats-ts-calc">
      <h4>Valeur du temps supplémentaire <small>${esc(libelle)} · calcul automatique SQ</small></h4>
      <dl class="vt-detail ts-resultat">
        <dt>Temps payé (${fmtH(sq.hPaie)})</dt><dd>${dollarsTS(sq.valPaie)}</dd>
        <dt>Temps compensé (${fmtH(sq.hBanque)})</dt><dd>${fmtH(sq.eqBanque)} en banque</dd>
        ${sq.eqBanque ? `<dt>Valeur de la banque ajoutée</dt><dd>${dollarsTS(sq.valBanque)}</dd>` : ""}
        <dt class="total">Montant brut payé estimé</dt><dd class="total">${dollarsTS(sq.valPaie)}</dd>
      </dl>
      <p class="aide">Salaire ${sal.manuel ? "ajusté" : "estimé"} de ${dollarsTS(sal.annuel)} (${esc(sal.emploi)}, ${esc(sal.echelon)}), soit ${dollarsTS(sal.tauxTS)}/h pour le temps supplémentaire (traitement ÷ 2 000, art. 12.01). Heures arrondies selon l'art. 12.09, à temps et demi ou à temps double, payées ou compensées selon votre choix pour chaque journée (art. 12.02, 12.10). Estimation : la paie officielle prévaut. Indemnité de repas (12.08) et rappels minimums (12.03) non inclus.</p>
    </div>`;
    }
    return `<div class="stats-ts-calc">
      <h4>Valeur du temps supplémentaire <small>${esc(libelle)}</small></h4>
      <div class="ts-reglages">
        <label><span>Taux horaire</span><input type="number" inputmode="decimal" min="0" step="0.01" id="ts-taux" value="${tsReglages.taux || ""}" placeholder="ex. 52,40"></label>
        <label><span>Majoration</span><select id="ts-mult"><option value="1">Temps simple</option><option value="1.5">Temps et demi</option><option value="2">Temps double</option></select></label>
        <label><span>Je le prends en</span><select id="ts-mode"><option value="paie">Paie</option><option value="banque">Banque de temps</option><option value="moitie">Moitié paie, moitié banque</option></select></label>
      </div>
      <dl class="vt-detail ts-resultat" id="ts-resultat" data-heures="${heuresTS}"></dl>
      <p class="aide">Estimation. Les taux et la majoration dépendent de votre convention collective et du type de temps supplémentaire : vérifiez-les. Vos taux restent sur cet appareil.</p>
    </div>`;
  }
  function majCalculTS() {
    const el = $("#ts-resultat");
    if (!el) return;
    const partPaie = tsReglages.mode === "paie" ? 1 : tsReglages.mode === "moitie" ? 0.5 : 0;
    if (el.dataset.sq) {
      const h = +el.dataset.heures || 0, eq = +el.dataset.eq || 0, val = +el.dataset.val || 0;
      el.innerHTML = `<dt>Heures supplémentaires</dt><dd>${fmtH(h)}</dd>
        <dt>Équivalent majoré</dt><dd>${fmtH(eq)}</dd>
        ${partPaie < 1 ? `<dt>En banque de temps (art. 12.11)</dt><dd>${fmtH(eq * (1 - partPaie))}</dd>` : ""}
        ${partPaie < 1 ? `<dt>Valeur de la banque</dt><dd>${dollarsTS(val * (1 - partPaie))}</dd>` : ""}
        ${partPaie > 0 ? `<dt class="total">Montant brut estimé</dt><dd class="total">${dollarsTS(val * partPaie)}</dd>` : ""}`;
      return;
    }
    const h = +el.dataset.heures || 0, eq = h * tsReglages.mult;
    const montant = eq * partPaie * (tsReglages.taux || 0);
    el.innerHTML = `<dt>Heures supplémentaires</dt><dd>${fmtH(h)}</dd>
      <dt>Équivalent majoré (× ${String(tsReglages.mult).replace(".", ",")})</dt><dd>${fmtH(eq)}</dd>
      ${partPaie < 1 ? `<dt>En banque de temps</dt><dd>${fmtH(eq * (1 - partPaie))}</dd>` : ""}
      ${partPaie > 0 ? `<dt class="total">Montant brut estimé</dt><dd class="total">${tsReglages.taux ? dollarsTS(montant) : "—"}</dd>` : ""}`;
  }
  function brancherCalculTS() {
    if (!$("#ts-taux") && $("#ts-mode")) {
      $("#ts-mode").value = tsReglages.mode;
      $("#ts-mode").addEventListener("input", () => { tsReglages.mode = $("#ts-mode").value; try { localStorage.setItem("pm-ts-reglages", JSON.stringify(tsReglages)); } catch { /* facultatif */ } majCalculTS(); });
      majCalculTS(); return;
    }
    if (!$("#ts-taux")) return;
    $("#ts-mult").value = String(tsReglages.mult); $("#ts-mode").value = tsReglages.mode;
    const sauver = () => {
      tsReglages.taux = Math.max(0, parseFloat(String($("#ts-taux").value).replace(",", ".")) || 0);
      tsReglages.mult = +$("#ts-mult").value || 1.5; tsReglages.mode = $("#ts-mode").value;
      try { localStorage.setItem("pm-ts-reglages", JSON.stringify(tsReglages)); } catch { /* facultatif */ }
      majCalculTS();
    };
    ["#ts-taux", "#ts-mult", "#ts-mode"].forEach((id) => $(id).addEventListener("input", sauver));
    majCalculTS();
  }
  const dateCourte = (iso, an) => new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: an === "jour" ? "short" : undefined, day: "numeric", month: "long", ...(an === true ? { year: "numeric" } : {}) });
  function rendrePaieStats() {
    const el = $("#stats-contenu");
    if (!etat.paie || !salaireSQ(etat.paie)) {
      $("#stats-periode").textContent = "Paie aux deux semaines";
      el.innerHTML = `<div class="paie-vide"><p>Pour calculer votre paie, indiquez d'abord votre date d'entrée et votre emploi dans <b>Mon compte › Paie et banques</b>.</p><button type="button" class="btn-principal" id="paie-aller">Configurer ma rémunération</button></div>`;
      $("#paie-aller").addEventListener("click", () => { $("#stats-voile").hidden = true; afficherVue("compte"); setTimeout(() => $("#rg-paie-bloc").scrollIntoView({ behavior: "smooth", block: "start" }), 250); });
      return;
    }
    const p = calculPaie(stats.paie), ret = retenuesPaie(p), r = p.r;
    const $$d = dollarsTS;
    $("#stats-periode").textContent = `Paie du ${dateCourte(p.verse, true)}`;
    const nomQ = (c) => (c && QUARTS[c] ? QUARTS[c].nom : "—");
    const lignesJours = p.jours.map((j) => {
      let quoi = "", val = "";
      if (j.primes !== undefined) { quoi = `${esc(nomQ(j.code))} ${j.h ? `<small>${esc(j.h[0])}–${esc(j.h[1])}</small>` : ""}`; val = j.primes ? "+ " + $$d(j.primes) : "—"; }
      else if (j.ts !== undefined) { quoi = `Temps supp. ${j.maj === 2 ? "× 2" : "× 1,5"} <small>payé${j.rappel && RAPPELS_TS[j.rappel] ? " · " + esc(RAPPELS_TS[j.rappel].nom.toLowerCase()) : ""}${j.minimum ? " · minimum appliqué" : ""}${j.repasH ? ` · repas ${fmtH(j.repasH)}` : ""}</small>`; val = "+ " + $$d(j.ts); }
      else if (j.banque !== undefined) { quoi = `Temps supp. ${j.maj === 2 ? "× 2" : "× 1,5"} <small>compensé</small>`; val = `<span class="perdu">+ ${fmtH(j.banque)} en banque</span>`; }
      else if (j.perdu !== undefined) { quoi = `${esc(nomQ(j.code))} <small>au lieu de ${esc(nomQ(j.prevu).toLowerCase())}</small>`; val = j.perdu ? `<span class="perdu">${$$d(j.perdu)} non versé</span>` : "—"; }
      else { quoi = esc(nomQ(j.code)); val = ""; }
      if (j.dispo) { quoi += `<small>+ disponibilité</small>`; val = (val ? val + "<br>" : "") + "+ " + $$d(j.dispo); }
      if (j.remplacement) { quoi += `<small>+ ${j.designation ? "désignation" : "remplacement"} (17.04${j.remplCourt ? " b : taux de chef d'équipe, moins de 4 jours" : ""})</small>`; val = (val ? val + "<br>" : "") + "+ " + $$d(j.remplacement); }
      if (j.repasNuit) { quoi += `<small>+ repas de nuit</small>`; }
      if (j.repasNP) { quoi += `<small>+ repas non pris (12.06)</small>`; val = (val ? val + "<br>" : "") + "+ " + $$d(j.repasNP); }
      if (j.sansTraitement) val = (val ? val + "<br>" : "") + `<span class="perdu">− ${$$d(j.sansTraitement)} sans traitement</span>`;
      if (j.tsp) { quoi += `<small>+ temps supp. payé ${j.tspMaj === 2 ? "× 2" : "× 1,5"}</small>`; val = (val ? val + "<br>" : "") + "+ " + $$d(j.tsp); }
      if (j.tspBanque) { quoi += `<small>+ temps supp. compensé ${j.tspMaj === 2 ? "× 2" : "× 1,5"}</small>`; val = (val ? val + "<br>" : "") + `<span class="perdu">+ ${fmtH(j.tspBanque)} en banque</span>`; }
      return `<tr><td>${esc(dateCourte(j.iso, "jour"))}</td><td>${quoi}</td><td>${val}</td></tr>`;
    }).join("");
    el.innerHTML = `
      <div class="paie-resume">
        <div><small>Brut</small><b>${$$d(p.brut)}</b></div>
        <div class="net"><small>Net estimé</small><b>${$$d(ret.net + p.repasNuit)}</b></div>
      </div>
      <p class="aide paie-periode">Versée le ${esc(dateCourte(p.verse, true))}${p.verse !== p.jeudi ? " (jour férié le jeudi)" : ""} · primes et temps supp. de la période du ${esc(dateCourte(p.debut))} au ${esc(dateCourte(p.fin, true))}</p>
      <dl class="vt-detail">
        <dt>Traitement (${$$d(p.sal.annuel)} ÷ 26)</dt><dd>${$$d(p.base)}</dd>
        ${p.retenueST ? `<dt>Absence sans traitement (${fmtH(p.hST)})</dt><dd>− ${$$d(p.retenueST)}</dd>` : ""}
        <dt>Prime de nuit (16.02, ${Math.round((p.jours.find((j) => j.detail) || { detail: { pctNuit: 0.11 } }).detail.pctNuit * 100)} %)</dt><dd>${$$d(p.prNuit)}</dd>
        <dt>Prime de soir (16.01, 0,73 $/h)</dt><dd>${$$d(p.prSoir)}</dd>
        <dt>Prime de fin de semaine (16.03, 4 %)</dt><dd>${$$d(p.prFds)}</dd>
        ${p.tsVal ? `<dt>Temps supplémentaire payé (${fmtH(p.tsH)})</dt><dd>${$$d(p.tsVal)}</dd>` : ""}
        ${p.indemRepas ? `<dt>Indemnités de repas (12.08)</dt><dd>${$$d(p.indemRepas)}</dd>` : ""}
        ${p.dispoVal ? `<dt>Disponibilité de service (art. 13)</dt><dd>${$$d(p.dispoVal)}</dd>` : ""}
        ${p.remplVal ? `<dt>Remplacement temporaire (17.04)</dt><dd>${$$d(p.remplVal)}</dd>` : ""}
        ${p.allocation ? `<dt>Allocation régionale (art. 18)</dt><dd>${$$d(p.allocation)}</dd>` : ""}
        ${p.habitVal ? `<dt>Allocation vestimentaire (19.01)</dt><dd>${$$d(p.habitVal)}</dd>` : ""}
        <dt class="total">Brut</dt><dd class="total">${$$d(p.brut)}</dd>
      </dl>
      <h4 class="paie-inter">Retenues</h4>
      <dl class="vt-detail">
        <dt>Impôt fédéral</dt><dd>${$$d(ret.fed)}</dd>
        <dt>Impôt du Québec</dt><dd>${$$d(ret.qc)}</dd>
        <dt>RRQ</dt><dd>${ret.rrq + ret.rrq2 ? $$d(ret.rrq + ret.rrq2) : `<span class="perdu">max. annuel atteint</span>`}</dd>
        <dt>Assurance-emploi</dt><dd>${ret.ae ? $$d(ret.ae) : `<span class="perdu">max. annuel atteint</span>`}</dd>
        <dt>RQAP</dt><dd>${ret.rqap ? $$d(ret.rqap) : `<span class="perdu">max. annuel atteint</span>`}</dd>
        <dt>Mes retenues du talon</dt><dd>${ret.autres ? $$d(ret.autres) : `<span class="perdu">à inscrire</span>`}</dd>
        ${p.repasNuit ? `<dt>Repas de nuit (21.07, non imposable)</dt><dd>+ ${$$d(p.repasNuit)}</dd>` : ""}
        <dt class="total">Net estimé</dt><dd class="total">${$$d(ret.net + p.repasNuit)}</dd>
      </dl>
      ${p.autreRegime.length ? `<p class="banque-avis">Cette période comprend un congé payé en partie par ${esc(p.autreRegime.join(" et par "))}. Ces montants ne sont pas estimés ici : la paie réelle sera différente.</p>` : ""}
      ${p.tsBanque ? `<p class="aide">Temps compensé : ${fmtH(p.tsBanque)} ajoutées à votre banque de temps (pas sur cette paie).</p>` : ""}
      ${p.rotation ? `<p class="aide">Prime de rotation (16.04) : environ ${$$d(p.rotation)} versés directement au REER collectif de l'APPQ, hors de votre paie nette.</p>` : ""}
      <details class="paie-jours"><summary>Détail des 14 jours</summary>
        <div class="table-defile"><table class="table-vitesse paie-table"><tbody>${lignesJours}</tbody></table></div>
        <p class="aide">Les primes sont versées seulement pour les heures régulières effectivement travaillées. Pour un V, une maladie ou une formation, l'app prend le quart prévu à votre rotation pour montrer la prime qui n'est pas versée.</p>
      </details>
      <button type="button" class="btn-secondaire banque-modifier" data-aller-reglages="rg-paie-bloc">Modifier mes retenues dans Mon compte</button>
      <p class="aide">Estimation : impôts calculés avec les taux 2026 sur la paie annualisée (méthode simplifiée), RRQ, assurance-emploi et RQAP avec leurs maximums annuels. Le temps supplémentaire est compté dans la paie de sa période, mais la Sûreté peut le verser jusqu'à 45 jours après la réclamation (20.03). Votre talon de paie fait foi.</p>`;
    brancherAllerReglages(el);
  }
  function rendreStats() {
    const src = affichee();
    $$("[data-stats]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.stats === stats.mode)));
    $("#stats-rapport").hidden = stats.mode !== "mois";
    compterSection("stats-" + stats.mode);
    const sqMoi = estSQ() && affichee() === hr;
    // Onglet Paie : réclamations et rémunération; onglet Horaire › Heures : heures du mois et de l'année
    const ctxPaie = stats.contexte === "paie";
    $$("[data-stats]").forEach((b) => { const m = b.dataset.stats; b.hidden = ctxPaie ? !MODES_PAIE.includes(m) || (m !== "ts" && !sqMoi) : MODES_PAIE.includes(m); });
    $$("[data-stats-contrat]").forEach((b) => (b.hidden = !ctxPaie));
    if (ctxPaie && !sqMoi && stats.mode !== "ts") { stats.mode = "ts"; rendreStats(); return; }
    if (!ctxPaie && MODES_PAIE.includes(stats.mode)) { stats.mode = "mois"; rendreStats(); return; }
    if (ctxPaie && etat.vue === "horaire") { for (const id of ["#hr-qui-bloc", "#hr-cible", "#hr-onglets-vue"]) $(id).hidden = true; $("#hr-titre").textContent = "Ma paie"; $("#hr-resume").textContent = sqMoi ? "Paie, réclamations et retraite" : "Réclamations";
      // Nouvelle barre : pas d'onglets en haut, le titre dit dans quelle section on est
      if (nav2()) { const nm = { paie: "Ma paie", banques: "Banques", ts: "Temps supp.", depenses: "Dépenses", retraite: "Retraite" }[stats.mode]; if (nm) $("#hr-titre").textContent = nm; $("#hr-resume").textContent = ""; } }
    $(".hr-mois-tete", $("#stats-voile")).classList.toggle("sans-fleches", stats.mode === "banques" || stats.mode === "retraite");
    const actif = $(`[data-stats='${stats.mode}']`); if (actif && actif.scrollIntoView) actif.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (stats.mode === "retraite") { rendreRetraiteStats(); return; }
    if (stats.mode === "depenses") { rendreDepensesStats(); return; }
    if (!src.config) { $("#stats-contenu").innerHTML = `<p class="vide">Configurez d'abord la rotation.</p>`; return; }
    if (stats.mode === "paie") { rendrePaieStats(); return; }
    if (stats.mode === "banques") { rendreBanquesStats(); return; }
    if (stats.mode === "ts") { rendreTSStats(); return; }
    if (stats.mode === "mois") {
      $("#stats-periode").textContent = new Date(stats.a, stats.m, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
      const r = calculerMois(stats.a, stats.m, src);
      $("#stats-contenu").innerHTML = `
        <div class="stats-totaux">
          <div><small>Heures travaillées</small><b>${fmtH(r.heures)}</b><span>${r.travailles} jour${r.travailles > 1 ? "s" : ""} de quart</span></div>
          <div class="ts"><small>Temps supplémentaire</small><b>${fmtH(r.ts)}</b><span>Total du mois</span></div>
        </div>
        <div class="stats-cats">${Object.entries(r.jours).sort((x, y) => y[1] - x[1]).map(([k, n]) => `<span class="q q-${esc(k)}"><b>${esc(QUARTS[k] ? QUARTS[k].nom : k)}</b>${n} jour${n > 1 ? "s" : ""}</span>`).join("")}</div>
        ${htmlCalculTS(r.ts, "du mois", paieActive() ? r : null)}`;
      brancherCalculTS();
    } else {
      $("#stats-periode").textContent = `Année ${stats.a}`;
      let tH = 0, tTS = 0, tJ = 0; const tot = { valPaie: 0, eqBanque: 0, valBanque: 0, hPaie: 0, hBanque: 0 };
      const lignes = Array.from({ length: 12 }, (_, m) => {
        const r = calculerMois(stats.a, m, src); tH += r.heures; tTS += r.ts; tJ += r.travailles; for (const k in tot) tot[k] += r[k];
        return `<tr><td>${esc(new Date(stats.a, m, 15).toLocaleDateString("fr-CA", { month: "long" }))}</td><td>${r.travailles}</td><td>${fmtH(r.heures)}</td><td>${r.ts ? fmtH(r.ts) : "—"}</td></tr>`;
      }).join("");
      $("#stats-contenu").innerHTML = `<div class="table-defile"><table class="table-vitesse stats-table"><thead><tr><th>Mois</th><th>Jours</th><th>Heures</th><th>Temps supp.</th></tr></thead>
        <tbody>${lignes}</tbody><tfoot><tr><td>Total</td><td>${tJ}</td><td>${fmtH(tH)}</td><td>${fmtH(tTS)}</td></tr></tfoot></table></div>
        ${htmlCalculTS(tTS, "de l'année", paieActive() ? tot : null)}`;
      brancherCalculTS();
    }
  }
  // Onglet Rémunération (SQ) ou Statistiques de l'horaire
  async function ouvrirOngletStats() {
    const d = new Date(); stats.a = d.getFullYear(); stats.m = d.getMonth(); stats.paie = 0;
    if (!stats.dejaOuvert) { stats.mode = stats.contexte === "paie" ? (estSQ() && affichee() === hr ? "paie" : "ts") : "mois"; stats.dejaOuvert = true; }
    try { await chargerPaie(); } catch { /* facultatif */ }
    rendreStats();
  }
  $$("[data-hr-vue]").forEach((b) => b.addEventListener("click", () => {
    hr.onglet = b.dataset.hrVue;
    stats.contexte = "horaire";
    if (hr.onglet === "stats" && MODES_PAIE.includes(stats.mode)) stats.mode = "mois";
    if (hr.onglet === "stats" && stats.contexte === "paie") setTimeout(() => visiteAutomatique("remuneration"), 900);
    rendreHoraire();
    if (hr.onglet === "stats") ouvrirOngletStats();
    if (hr.onglet === "poste" || hr.onglet === "ts") chargerPoste(true);
    $("#vue-horaire").scrollTop = 0;
  }));
  $$("[data-stats]").forEach((b) => b.addEventListener("click", () => { stats.mode = b.dataset.stats; rendreStats(); }));
  $("#stats-prec").addEventListener("click", () => { if (stats.mode === "paie") { stats.paie--; rendreStats(); return; } if (stats.mode === "annee") stats.a--; else if (stats.m === 0) { stats.m = 11; stats.a--; } else stats.m--; rendreStats(); });
  $("#stats-suiv").addEventListener("click", () => { if (stats.mode === "paie") { stats.paie++; rendreStats(); return; } if (stats.mode === "annee") stats.a++; else if (stats.m === 11) { stats.m = 0; stats.a++; } else stats.m++; rendreStats(); });
  /* ---------------- Réclamations : temps supplémentaire (art. 12) et compte de dépenses (art. 21, annexe K) ---------------- */
  // Ouvre le contrat de travail sur une question précise (lien entre les réclamations et les clauses)
  function ouvrirClause(question) {
    if (!accesConvention()) return toast("Le contrat de travail n'est offert qu'aux membres dont la convention est dans l'app.");
    $("#stats-voile").hidden = true;
    afficherVue("convention");
    setTimeout(() => {
      if ($("#cv-form").hidden) { toast("Lisez l'avis, touchez « J'ai compris », puis revenez."); return; }
      reveillerVoix(); poserQuestionConvention(question);
    }, 200);
  }
  const boutonsClauses = (liste) => `<div class="puces rc-clauses">${liste.map(([art, q]) => `<button type="button" data-clause="${esc(q)}">${esc(art)}</button>`).join("")}</div>`;
  function brancherClauses(el) { $$("[data-clause]", el).forEach((b) => b.addEventListener("click", () => ouvrirClause(b.dataset.clause))); }
  const CLAUSES_TS = [
    ["12.01 Taux horaire", "12.01 taux du temps supplémentaire traitement divisé par 2000"],
    ["12.02 Temps et demi, temps double", "12.02 temps et demi temps double temps supplémentaire"],
    ["12.03 Rappel minimum", "12.03 rappel au travail minimum de trois heures"],
    ["12.06 Repas non pris", "12.06 repas ou période de repos non pris"],
    ["12.08 Repas et indemnité", "12.08 heure de repas indemnité temps supplémentaire"],
    ["12.09 Arrondi", "12.09 fraction d'heure temps supplémentaire quinze minutes"],
    ["12.10 Banque de temps", "12.10 temps supplémentaire compensé en temps banque"],
    ["20.03 Paiement en 45 jours", "20.03 temps supplémentaire payé dans les quarante-cinq jours suivant la réclamation"],
  ];
  const CLAUSES_DEP = [
    ["21.01 Déboursés et pièces", "21.01 remboursement des déboursés pièces justificatives"],
    ["21.02 Taux de repas", "21.02 frais de repas taux annexe K majorés parallèle"],
    ["21.03 Coucher et heures de repas", "21.03 coucher en voyage heures normales de repas"],
    ["21.06 Repas hors territoire", "21.06 remboursement des repas extérieur du territoire du poste 130 kilomètres"],
    ["21.07 Repas de nuit", "21.07 repas de nuit relève entre 19 h et 1 h"],
    ["21.10 Kilométrage", "21.10 véhicule personnel kilomètre frais de péage"],
    ["21.11 Buanderie", "21.11 frais de buanderie et de nettoyage plus de trois jours"],
    ["21.12 Appels", "21.12 indemnité appels téléphoniques deux couchers consécutifs"],
  ];

  // Lignes de TS du mois avec la valeur selon l'art. 12 (SQ seulement)
  function lignesTSValorisees(a, m) {
    const src = affichee(), r = calculerMois(a, m, src), paie = paieActive() ? etat.paie : null;
    const lignes = r.lignesTS.filter((l) => !l.formation).map((l) => {
      const e = eqTS(l.d, l.maj || 1.5, l.o || {});
      const sal = paie ? salaireSQ(paie, l.iso) : null;
      const arts = ["12.09"];
      if ((l.maj || 1.5) >= 2) arts.push("12.02");
      if (e.repasH) arts.push("12.08");
      if (e.minimum) arts.push(l.o && l.o.rappel === "hebdo12" ? "ann. I 2.1" : "12.03");
      if (l.repasNP) arts.push("12.06");
      if (l.pris === "banque") arts.push("12.10");
      const plus30 = paie && designationPlus30(l.iso, paie);
      if (plus30 && l.comme === "sergent") arts.push("17.04 d");
      return { ...l, e, valeur: sal ? e.eq * tauxTSJour(l.iso, l.comme, paie) : null, arts };
    });
    const tot = lignes.reduce((t, l) => {
      t.h += l.d; t.eq += l.e.eq; t.ind += l.e.indemnite;
      if (l.pris === "banque") t.banque += l.e.eq; else if (l.valeur !== null) t.paye += l.valeur;
      return t;
    }, { h: 0, eq: 0, paye: 0, banque: 0, ind: 0 });
    return { r, lignes, tot, sq: !!paie };
  }
  function rendreTSStats() {
    const el = $("#stats-contenu");
    $("#stats-periode").textContent = new Date(stats.a, stats.m, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    const { lignes, tot, sq } = lignesTSValorisees(stats.a, stats.m);
    const x = (n) => String(n).replace(".", ",");
    el.innerHTML = `
      <div class="stats-totaux">
        <div class="ts"><small>Temps supplémentaire</small><b>${fmtH(tot.h)}</b><span>${lignes.length} période${lignes.length > 1 ? "s" : ""}</span></div>
        <div><small>${sq ? "Montant brut à réclamer" : "Équivalent majoré"}</small><b>${sq ? dollarsTS(tot.paye) : fmtH(tot.eq)}</b><span>${sq && tot.banque ? fmtH(tot.banque) + " en banque" : sq ? "Payé" : "Heures × majoration"}</span></div>
      </div>
      ${lignes.length ? `<ul class="rc-liste">${lignes.map((l) => `<li>
        <div class="rc-l1"><b>${esc(dateCourte(l.iso, "jour"))}</b><span>${l.h ? esc(l.h[0] + " – " + l.h[1]) : esc(fmtH(l.d))}</span><b class="rc-mnt">${l.valeur !== null && l.pris !== "banque" ? dollarsTS(l.valeur) : l.pris === "banque" ? fmtH(l.e.eq) + " banque" : fmtH(l.e.eq)}</b></div>
        <small>${esc(fmtH(l.d))} réelles → ${esc(fmtH(l.e.h))} arrondies × ${x(l.maj || 1.5)}${l.e.repasH ? ` + ${x(l.e.repasH)} h de repas` : ""}${l.e.minimum ? ` · minimum de rappel appliqué` : ""} = <b>${esc(fmtH(l.e.eq))}</b>${l.e.indemnite ? ` · indemnité ${dollarsTS(l.e.indemnite)}` : ""}</small>
        <small class="rc-note">${esc(l.note || "")}</small>
        <span class="rc-arts">${l.arts.map((a) => `<i>${esc(a)}</i>`).join("")}</span>
      </li>`).join("")}</ul>`
      : `<p class="vide">Aucun temps supplémentaire ce mois-ci. Ajoutez-le dans le calendrier : touchez la journée › Temps supp.</p>`}
      ${sq && tot.ind ? `<p class="aide">Indemnités de repas (12.08) : ${dollarsTS(tot.ind)}, à réclamer avec le temps supplémentaire.</p>` : ""}
      ${lignes.length ? `<button type="button" class="btn-principal rc-pdf" id="rc-ts-pdf">Réclamation de temps supplémentaire (PDF)</button>` : ""}
      <h4 class="rc-titre">Ce que dit le contrat de travail</h4>
      ${estSQ() ? boutonsClauses(CLAUSES_TS) : ""}
      <p class="aide">${sq ? "Calcul selon l'art. 12 du contrat APPQ 2022-2028 : heures arrondies (12.09), majoration (12.02), heure de repas (12.08) et minimums de rappel (12.03). La Sûreté paie dans les 45 jours suivant la réclamation (20.03). " : ""}Estimation : la feuille officielle de votre organisation et votre talon de paie font foi. Touchez un article pour lire la clause.</p>`;
    brancherClauses(el);
    const b = $("#rc-ts-pdf"); if (b) b.addEventListener("click", rapportTS);
  }
  function ouvrirDocument(html, nomFichier) {
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    const w = window.open(url, "_blank");
    if (!w) { const a = document.createElement("a"); a.href = url; a.download = nomFichier; document.body.appendChild(a); a.click(); a.remove(); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const STYLE_DOC = `body{font:13px/1.45 system-ui,Segoe UI,Roboto,Arial,sans-serif;color:#111;margin:28px}h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 6px}p{margin:0 0 12px;color:#444}
      table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#eee}td.n,th.n{text-align:right;white-space:nowrap}tfoot td{font-weight:700}
      .imprimer{margin:16px 0;padding:10px 16px;font-weight:700;border:0;border-radius:8px;background:#F2B33D;cursor:pointer}.pied{margin-top:18px;font-size:11px}@media print{.imprimer{display:none}body{margin:12mm}}`;
  const enteteDoc = () => { const p = etat.profil; return `<p>${esc([p.grade, p.nom_complet].filter(Boolean).join(" "))}${p.matricule ? " · Matricule " + esc(p.matricule) : ""}${p.unite ? " · " + esc(p.unite) : ""}${p.corps_police ? " · " + esc(p.corps_police) : ""}</p>`; };
  function rapportTS() {
    const { r, lignes, tot, sq } = lignesTSValorisees(stats.a, stats.m);
    const mois = new Date(stats.a, stats.m, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    const det = (ts) => CHAMPS_TS.filter(([k]) => ts[k]).map(([k, l]) => `<b>${esc(l)} :</b> ${esc(ts[k])}`).join("<br>");
    const x = (n) => String(n).replace(".", ",");
    const formations = r.lignesTS.filter((l) => l.formation);
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Temps supplémentaire — ${esc(mois)}</title><style>${STYLE_DOC}</style></head><body>
      <h1>Réclamation de temps supplémentaire — ${esc(mois)}</h1>
      ${enteteDoc()}
      <button class="imprimer" onclick="print()">Imprimer ou enregistrer en PDF</button>
      ${lignes.length ? `<table><thead><tr><th>Date</th><th>Heures</th><th class="n">Durée</th><th class="n">Arrondie (12.09)</th><th class="n">Taux</th><th class="n">Équivalent</th><th>Pris en</th>${sq ? `<th class="n">Valeur</th>` : ""}<th>Articles</th><th>Détails</th></tr></thead><tbody>
      ${lignes.map((l) => `<tr><td>${esc(new Date(l.iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" }))}</td><td>${l.h ? esc(l.h[0] + " – " + l.h[1]) : "—"}</td><td class="n">${fmtH(l.d)}</td><td class="n">${fmtH(l.e.h)}</td><td class="n">× ${x(l.maj || 1.5)}</td><td class="n">${fmtH(l.e.eq)}${l.e.repasH ? `<br><small>dont ${x(l.e.repasH)} h repas (12.08)</small>` : ""}${l.e.minimum ? `<br><small>minimum de rappel</small>` : ""}</td><td>${l.pris === "banque" ? "Banque" : "Paie"}</td>${sq ? `<td class="n">${dollarsTS(l.valeur || 0)}</td>` : ""}<td>${esc(l.arts.join(", "))}</td><td>${det(l.ts) || ""}${l.note ? `${det(l.ts) ? "<br>" : ""}${esc(l.note)}` : ""}</td></tr>`).join("")}
      </tbody><tfoot><tr><td colspan="2">Total</td><td class="n">${fmtH(tot.h)}</td><td></td><td></td><td class="n">${fmtH(tot.eq)}</td><td>${tot.banque ? fmtH(tot.banque) + " en banque" : ""}</td>${sq ? `<td class="n">${dollarsTS(tot.paye)}</td>` : ""}<td colspan="2">${tot.ind ? `Indemnités de repas (12.08) : ${dollarsTS(tot.ind)}` : ""}</td></tr></tfoot></table>` : "<p>Aucun temps supplémentaire ce mois-ci.</p>"}
      ${formations.length ? `<h2>Formations avec détails</h2><table><thead><tr><th>Date</th><th>Heures</th><th>Détails</th></tr></thead><tbody>${formations.map((l) => `<tr><td>${esc(new Date(l.iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" }))}</td><td>${l.h ? esc(l.h[0] + " – " + l.h[1]) : "—"}</td><td>${det(l.ts) || esc(l.note || "")}</td></tr>`).join("")}</tbody></table>` : ""}
      ${estSQ() ? `<p class="pied">Calcul selon l'article 12 du contrat de travail APPQ 2022-2028 : taux horaire = traitement ÷ 2 000 (12.01), majoration (12.02), rappel minimum (12.03), repas non pris (12.06), heure de repas et indemnité (12.08), arrondi (12.09), compensation en banque (12.10). Paiement dans les 45 jours suivant la réclamation (20.03).</p>` : ""}
      <p class="pied">Généré par Police Management le ${esc(new Date().toLocaleString("fr-CA"))}. Document de travail : la feuille officielle de votre organisation et votre talon de paie prévalent.</p></body></html>`;
    ouvrirDocument(html, `temps-supplementaire-${stats.a}-${String(stats.m + 1).padStart(2, "0")}.html`);
  }
  $("#stats-rapport").addEventListener("click", rapportTS);

  // Annexe K (taux en vigueur : repas au 1er avril 2024, kilométrage au 1er octobre 2024)
  const ANNEXE_K = { dej: 14.7, din: 20.2, soup: 30.5, nuit: 30.5, km1: 0.62, km2: 0.545, seuilKm: 8000, kmExtra: 0.155, coucher: 7.75, horsHotel: 22.25, appels: 2.45 };
  const dep = { items: [], charge: false, edition: null };
  async function chargerDepenses(forcer) {
    if (dep.charge && dep.pour === etat.profil.id && !forcer) return;
    dep.pour = etat.profil.id; dep.edition = null;
    const { data, error } = await sb.from("depenses_sq").select("items").eq("user_id", etat.profil.id).maybeSingle();
    if (error) throw error;
    dep.items = (data && Array.isArray(data.items)) ? data.items : [];
    dep.charge = true;
  }
  async function sauverDepenses() {
    const { error } = await sb.from("depenses_sq").upsert({ user_id: etat.profil.id, items: dep.items, maj_le: new Date().toISOString() });
    if (error) throw error;
  }
  const cleKm = (an) => `pm-dep-km-${etat.profil ? etat.profil.id : ""}-${an}`;
  const kmDebutAnnee = (an) => { try { return Math.max(0, +localStorage.getItem(cleKm(an)) || 0); } catch { return 0; } };
  // Calcule chaque dépense : kilométrage selon le cumul de l'année (seuil de 8 000 km), appels si 2 couchers consécutifs (21.12)
  function calculerDepenses() {
    const tri = [...dep.items].sort((x, y) => x.iso.localeCompare(y.iso) || String(x.id).localeCompare(String(y.id)));
    const cumul = {}, couchers = new Set(tri.filter((d) => d.coucher).map((d) => d.iso));
    const voisin = (iso, n) => { const d = new Date(iso + "T12:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
    const res = {};
    for (const d of tri) {
      const an = d.iso.slice(0, 4);
      if (cumul[an] === undefined) cumul[an] = kmDebutAnnee(an);
      const maj = 1 + (+d.zone || 0) / 100;
      const repas = ((d.dej ? ANNEXE_K.dej : 0) + (d.din ? ANNEXE_K.din : 0) + (d.soup ? ANNEXE_K.soup : 0) + (d.nuit ? ANNEXE_K.nuit : 0)) * maj;
      const km = Math.max(0, +d.km || 0), k1 = Math.max(0, Math.min(km, ANNEXE_K.seuilKm - cumul[an])), k2 = km - k1;
      cumul[an] += km;
      const kilometrage = k1 * ANNEXE_K.km1 + k2 * ANNEXE_K.km2 + Math.max(0, +d.kmExtra || 0) * ANNEXE_K.kmExtra;
      const peage = Math.max(0, +d.peage || 0);
      const appels = d.coucher && (couchers.has(voisin(d.iso, -1)) || couchers.has(voisin(d.iso, 1)));
      const coucher = d.coucher ? ANNEXE_K.coucher + (d.horsHotel ? ANNEXE_K.horsHotel : 0) + (appels ? ANNEXE_K.appels : 0) : 0;
      const autres = Math.max(0, +d.autre || 0) + Math.max(0, +d.buanderie || 0);
      res[d.id] = { repas, kilometrage, k1, k2, peage, coucher, appels, autres, total: repas + kilometrage + peage + coucher + autres };
    }
    return res;
  }
  async function rendreDepensesStats() {
    const el = $("#stats-contenu");
    $("#stats-periode").textContent = new Date(stats.a, stats.m, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    if (!dep.charge || dep.pour !== etat.profil.id) {
      el.innerHTML = `<p class="vide">Chargement…</p>`;
      try { await chargerDepenses(); } catch (e) { el.innerHTML = `<p class="vide">${esc(traduireErreur(e))}</p>`; return; }
      if (stats.mode !== "depenses") return;
    }
    const pref = `${stats.a}-${String(stats.m + 1).padStart(2, "0")}`;
    const calc = calculerDepenses();
    const mois = dep.items.filter((d) => d.iso.startsWith(pref)).sort((x, y) => x.iso.localeCompare(y.iso));
    const total = mois.reduce((t, d) => t + (calc[d.id] ? calc[d.id].total : 0), 0);
    const kmMois = mois.reduce((t, d) => t + (+d.km || 0), 0);
    const ed = dep.edition ? dep.items.find((d) => d.id === dep.edition) : null;
    const v = (k, def = "") => (ed && ed[k] !== undefined && ed[k] !== null ? ed[k] : def);
    const coche = (k) => (ed && ed[k] ? "checked" : "");
    el.innerHTML = `
      <div class="stats-totaux">
        <div class="ts"><small>Total à réclamer</small><b>${dollarsTS(total)}</b><span>${mois.length} journée${mois.length > 1 ? "s" : ""}</span></div>
        <div><small>Kilométrage</small><b>${Math.round(kmMois)} km</b><span>véhicule personnel</span></div>
      </div>
      ${mois.length ? `<ul class="rc-liste">${mois.map((d) => { const c = calc[d.id]; return `<li>
        <div class="rc-l1"><b>${esc(dateCourte(d.iso, "jour"))}</b><span>${esc(d.motif || "")}</span><b class="rc-mnt">${dollarsTS(c.total)}</b></div>
        <small>${[c.repas ? `Repas ${dollarsTS(c.repas)}` : "", d.km || d.kmExtra ? `${Math.round(+d.km || 0)} km ${dollarsTS(c.kilometrage)}` : "", c.peage ? `Péages ${dollarsTS(c.peage)}` : "", c.coucher ? `Coucher ${dollarsTS(c.coucher)}${c.appels ? " (appels inclus)" : ""}` : "", c.autres ? `Déboursés ${dollarsTS(c.autres)}` : ""].filter(Boolean).join(" · ")}</small>
        <span class="rc-actions"><button type="button" class="lien" data-dep-modifier="${esc(d.id)}">Modifier</button><button type="button" class="lien danger" data-dep-retirer="${esc(d.id)}">Retirer</button></span>
      </li>`; }).join("")}</ul>` : `<p class="vide">Aucune dépense ce mois-ci.</p>`}
      ${mois.length ? `<button type="button" class="btn-principal rc-pdf" id="rc-dep-pdf">Compte de dépenses (PDF)</button>` : ""}
      <details class="panneau rc-form" id="dep-form-bloc" ${ed ? "open" : ""}>
        <summary><b>${ed ? "Modifier la dépense" : "+ Ajouter une dépense"}</b></summary>
        <form id="dep-form" class="paie-champs" autocomplete="off" novalidate>
          <label><span>Date</span><input type="date" name="iso" required value="${esc(v("iso", pref + "-" + String(Math.min(new Date().getDate(), 28)).padStart(2, "0")))}"></label>
          <label class="large"><span>Motif (ex. formation à Nicolet, cour à Québec)</span><input name="motif" maxlength="80" value="${esc(v("motif"))}" placeholder="Sans numéro de dossier ni nom"></label>
          <fieldset class="large rc-repas"><legend>Repas (annexe K)</legend>
            <label><input type="checkbox" name="dej" ${coche("dej")}> Déjeuner 14,70 $</label>
            <label><input type="checkbox" name="din" ${coche("din")}> Dîner 20,20 $</label>
            <label><input type="checkbox" name="soup" ${coche("soup")}> Souper 30,50 $</label>
            <label><input type="checkbox" name="nuit" ${coche("nuit")}> Repas de nuit 30,50 $ (21.07)</label>
          </fieldset>
          <label class="large"><span>Lieu des repas (21.02 b)</span><select name="zone">
            <option value="0">Au sud du 49ᵉ parallèle</option>
            <option value="30" ${String(v("zone")) === "30" ? "selected" : ""}>Entre le 49ᵉ et le 50ᵉ parallèle (+30 %)</option>
            <option value="50" ${String(v("zone")) === "50" ? "selected" : ""}>Au nord du 50ᵉ, sauf Baie-Comeau, Port-Cartier, Sept-Îles (+50 %)</option>
          </select></label>
          <label><span>Km, véhicule personnel (21.10)</span><input type="number" inputmode="decimal" min="0" name="km" value="${esc(v("km", ""))}"></label>
          <label><span>Km en forêt, gravier ou remorque</span><input type="number" inputmode="decimal" min="0" name="kmExtra" value="${esc(v("kmExtra", ""))}"></label>
          <label><span>Péages ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" name="peage" value="${esc(v("peage", ""))}"></label>
          <label class="large hr-tsp-interrupteur"><input type="checkbox" name="coucher" ${coche("coucher")}><span><b>Coucher à l'extérieur (21.03)</b><small>Allocation de 7,75 $; appels de 2,45 $ ajoutés si 2 couchers consécutifs (21.12)</small></span></label>
          <label class="large hr-tsp-interrupteur"><input type="checkbox" name="horsHotel" ${coche("horsHotel")}><span><b>Logé ailleurs qu'à l'hôtel</b><small>22,25 $ de plus (21.05)</small></span></label>
          <label><span>Autres déboursés avec pièces ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" name="autre" value="${esc(v("autre", ""))}" placeholder="Hôtel, stationnement…"></label>
          <label><span>Buanderie, plus de 3 jours ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" name="buanderie" value="${esc(v("buanderie", ""))}"></label>
          <label class="large"><span>Description des déboursés</span><input name="autreDesc" maxlength="120" value="${esc(v("autreDesc"))}" placeholder="ex. Hôtel 2 nuits, stationnement"></label>
          <div class="large fc-ligne"><button type="submit" class="btn-principal" style="margin:0">${ed ? "Enregistrer" : "Ajouter"}</button>${ed ? `<button type="button" class="lien" id="dep-annuler">Annuler</button>` : ""}</div>
        </form>
      </details>
      <details class="panneau rc-form"><summary><b>Kilométrage de l'année</b><small> seuil de 8 000 km</small></summary>
        <p class="aide">Les 8 000 premiers km de l'année sont remboursés à 0,62 $, les suivants à 0,545 $ (annexe K). L'app additionne les km inscrits ici. Si vous avez fait des km avant d'utiliser l'app, inscrivez-les (gardé sur cet appareil).</p>
        <label class="ref" for="dep-km-debut">Km déjà parcourus en ${stats.a} avant l'app</label>
        <input id="dep-km-debut" type="number" inputmode="decimal" min="0" value="${kmDebutAnnee(String(stats.a)) || ""}">
      </details>
      <h4 class="rc-titre">Ce que dit le contrat de travail</h4>
      ${boutonsClauses(CLAUSES_DEP)}
      <p class="aide">Taux de l'annexe K du contrat APPQ 2022-2028. Au plus un déjeuner, un dîner et un souper par 24 h en voyage (21.08). Les déboursés, péages et frais de buanderie demandent des pièces justificatives (21.01, 21.10, 21.11). Visible par vous seulement. N'inscrivez aucun numéro de dossier ni renseignement sur une personne.</p>`;
    brancherClauses(el);
    const pdf = $("#rc-dep-pdf"); if (pdf) pdf.addEventListener("click", () => rapportDepenses(mois, calc));
    $("#dep-km-debut").addEventListener("change", (e) => { try { localStorage.setItem(cleKm(stats.a), String(Math.max(0, +e.target.value || 0))); } catch { /* facultatif */ } rendreDepensesStats(); });
    const annuler = $("#dep-annuler"); if (annuler) annuler.addEventListener("click", () => { dep.edition = null; rendreDepensesStats(); });
    $$("[data-dep-modifier]", el).forEach((b) => b.addEventListener("click", () => { dep.edition = b.dataset.depModifier; rendreDepensesStats(); setTimeout(() => $("#dep-form-bloc").scrollIntoView({ behavior: "smooth", block: "start" }), 50); }));
    $$("[data-dep-retirer]", el).forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const avant = dep.items;
      dep.items = dep.items.filter((d) => d.id !== b.dataset.depRetirer);
      try { await sauverDepenses(); toast("Dépense retirée"); } catch (e) { dep.items = avant; toast(traduireErreur(e)); }
      rendreDepensesStats();
    }));
    $("#dep-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.target, n = (k) => { const x = parseFloat(String(f[k].value).replace(",", ".")); return x > 0 ? Math.round(x * 100) / 100 : 0; };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f.iso.value)) return toast("Choisissez la date");
      const item = { id: ed ? ed.id : (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), iso: f.iso.value, motif: f.motif.value.trim().slice(0, 80),
        dej: f.dej.checked, din: f.din.checked, soup: f.soup.checked, nuit: f.nuit.checked, zone: +f.zone.value || 0,
        km: n("km"), kmExtra: n("kmExtra"), peage: n("peage"), coucher: f.coucher.checked, horsHotel: f.horsHotel.checked && f.coucher.checked,
        autre: n("autre"), buanderie: n("buanderie"), autreDesc: f.autreDesc.value.trim().slice(0, 120) };
      const vide = !item.dej && !item.din && !item.soup && !item.nuit && !item.km && !item.kmExtra && !item.peage && !item.coucher && !item.autre && !item.buanderie;
      if (vide) return toast("Inscrivez au moins un repas, des km, un coucher ou un déboursé");
      if (dep.items.length >= 1500 && !ed) return toast("Limite atteinte : retirez d'anciennes dépenses");
      const avant = dep.items;
      dep.items = ed ? dep.items.map((d) => (d.id === ed.id ? item : d)) : [...dep.items, item];
      try { await sauverDepenses(); toast(ed ? "Dépense modifiée" : "Dépense ajoutée"); dep.edition = null; }
      catch (e) { dep.items = avant; return toast(traduireErreur(e)); }
      const [ya, mo] = item.iso.split("-").map(Number); stats.a = ya; stats.m = mo - 1;
      rendreDepensesStats();
    });
  }
  function rapportDepenses(mois, calc) {
    const nomMois = new Date(stats.a, stats.m, 15).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    const t = { repas: 0, kilometrage: 0, peage: 0, coucher: 0, autres: 0, total: 0, km: 0 };
    for (const d of mois) { const c = calc[d.id]; for (const k of ["repas", "kilometrage", "peage", "coucher", "autres", "total"]) t[k] += c[k]; t.km += +d.km || 0; }
    const repasTxt = (d) => [d.dej && "Déj.", d.din && "Dîn.", d.soup && "Soup.", d.nuit && "Nuit"].filter(Boolean).join(", ") + (+d.zone ? ` (+${d.zone} %)` : "");
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Compte de dépenses — ${esc(nomMois)}</title><style>${STYLE_DOC}</style></head><body>
      <h1>Compte de dépenses — ${esc(nomMois)}</h1>
      ${enteteDoc()}
      <button class="imprimer" onclick="print()">Imprimer ou enregistrer en PDF</button>
      <table><thead><tr><th>Date</th><th>Motif</th><th>Repas</th><th class="n">Repas $</th><th class="n">Km</th><th class="n">Kilométrage $</th><th class="n">Péages</th><th class="n">Coucher</th><th>Déboursés</th><th class="n">Total</th></tr></thead><tbody>
      ${mois.map((d) => { const c = calc[d.id]; return `<tr><td>${esc(new Date(d.iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" }))}</td><td>${esc(d.motif || "")}</td><td>${esc(repasTxt(d))}</td><td class="n">${c.repas ? dollarsTS(c.repas) : ""}</td><td class="n">${d.km ? Math.round(d.km) : ""}${d.kmExtra ? `<br><small>+${Math.round(d.kmExtra)} gravier</small>` : ""}</td><td class="n">${c.kilometrage ? dollarsTS(c.kilometrage) : ""}</td><td class="n">${c.peage ? dollarsTS(c.peage) : ""}</td><td class="n">${c.coucher ? dollarsTS(c.coucher) : ""}${d.horsHotel ? "<br><small>hors hôtel</small>" : ""}${c.appels ? "<br><small>appels 21.12</small>" : ""}</td><td>${c.autres ? dollarsTS(c.autres) : ""}${d.autreDesc ? `<br><small>${esc(d.autreDesc)}</small>` : ""}${d.buanderie ? `<br><small>dont buanderie ${dollarsTS(+d.buanderie)}</small>` : ""}</td><td class="n">${dollarsTS(c.total)}</td></tr>`; }).join("")}
      </tbody><tfoot><tr><td colspan="3">Total</td><td class="n">${dollarsTS(t.repas)}</td><td class="n">${Math.round(t.km)}</td><td class="n">${dollarsTS(t.kilometrage)}</td><td class="n">${dollarsTS(t.peage)}</td><td class="n">${dollarsTS(t.coucher)}</td><td>${dollarsTS(t.autres)}</td><td class="n">${dollarsTS(t.total)}</td></tr></tfoot></table>
      <p class="pied">Taux de l'annexe K du contrat de travail APPQ 2022-2028 (repas au 1er avril 2024, kilométrage au 1er octobre 2024) : déjeuner 14,70 $, dîner 20,20 $, souper et repas de nuit 30,50 $, majorés de 30 % ou 50 % selon le parallèle (21.02 b); 0,62 $/km jusqu'à 8 000 km par année, puis 0,545 $/km, plus 0,155 $/km en forêt, sur gravier ou avec remorque (21.10); coucher 7,75 $ (21.03), 22,25 $ de plus hors hôtel (21.05), appels 2,45 $ par coucher pour 2 couchers consécutifs (21.12). Pièces justificatives à joindre pour les déboursés, les péages et la buanderie (21.01, 21.10, 21.11). Au plus un déjeuner, un dîner et un souper par 24 h en voyage (21.08).</p>
      <p class="pied">Généré par Police Management le ${esc(new Date().toLocaleString("fr-CA"))}. Document de travail : le formulaire officiel de votre organisation et son approbation prévalent.</p></body></html>`;
    ouvrirDocument(html, `compte-depenses-${stats.a}-${String(stats.m + 1).padStart(2, "0")}.html`);
  }

  /* ---------------- Retraite : estimation selon le RRMSQ (Retraite Québec, 2026) ---------------- */
  // Rente de base : 2,3 % × salaire moyen × service avant 1992, plus 2 % × salaire moyen limité × service après 1991 (max. 38 ans).
  // Rente temporaire : 0,3 % × salaire limité × service après 1991, jusqu'à 65 ans. Sans réduction : 25 ans de service, facteur 75 ou 60 ans.
  // Avec réduction : 20 ans de service; 0,5 %/mois (service avant 1992), 0,25 %/mois (1992-2017), 5 %/an (après 2017).
  const RRMSQ = { maxService: 38, salaireMax2026: 196611, cotisation2026: 11.5, source: "https://www.retraitequebec.gouv.qc.ca/fr/publications/regimes-retraite-secteur-public/rrmsq" };
  // Réglages de retraite : sur l'appareil seulement, par membre
  let ret = {};
  const cleRet = () => "pm-retraite-" + (etat.profil ? etat.profil.id : "");
  const lireRet = () => { try { ret = JSON.parse(localStorage.getItem(cleRet()) || "{}") || {}; } catch { ret = {}; } };
  const sauverRet = () => { try { localStorage.setItem(cleRet(), JSON.stringify(ret)); } catch { /* facultatif */ } };
  const ajoutMois = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1 + n, 1)); const fin = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, fin)).padStart(2, "0")}`; };
  const ansEntre = (a, b) => Math.max(0, moisEntre(a, b) / 12);
  function estimerRetraite(entree, naiss, salaire, ajust, depart) {
    const service = (iso) => Math.max(0, ansEntre(entree, iso) + ajust);
    const age = (iso) => ansEntre(naiss, iso);
    const a65 = ajoutMois(naiss, 65 * 12);
    // Pas d'un mois, aligné sur le jour d'entrée (les années de service se comptent à partir de ce jour)
    const auj = aujourdhuiISO(), jourE = entree.slice(8, 10);
    let debut = auj > entree ? `${auj.slice(0, 7)}-${jourE}` : entree;
    if (debut.slice(8, 10) !== jourE || debut < auj) debut = ajoutMois(debut.slice(0, 8) + "01", debut < auj ? 1 : 0).slice(0, 8) + jourE;
    let sansRed = null, avecRed = null;
    for (let iso = debut; iso <= a65; iso = ajoutMois(iso, 1)) {
      const s = service(iso), g = age(iso);
      if (!avecRed && s >= 20) avecRed = iso;
      if (s >= 25 || g + s >= 75 || g >= 60) { sansRed = iso; break; }
    }
    if (!sansRed) sansRed = a65;
    const D = depart || sansRed;
    // Service par période (l'ajustement est ajouté à la période la plus récente)
    const seg = (de, a) => (a <= de ? 0 : ansEntre(de, a));
    const borne = (x) => (x < entree ? entree : x > D ? D : x);
    let s91 = seg(borne(entree), borne("1992-01-01")), s17 = seg(borne("1992-01-01"), borne("2018-01-01")), s18 = Math.max(0, seg(borne("2018-01-01"), D) + ajust);
    let exces = s91 + s17 + s18 - RRMSQ.maxService;
    for (const k of ["s18", "s17", "s91"]) { if (exces <= 0) break; const v = k === "s18" ? s18 : k === "s17" ? s17 : s91; const r = Math.min(v, exces); if (k === "s18") s18 -= r; else if (k === "s17") s17 -= r; else s91 -= r; exces -= r; }
    const lim = Math.min(salaire, RRMSQ.salaireMax2026);
    const p91 = 0.023 * salaire * s91, p17 = 0.02 * lim * s17, p18 = 0.02 * lim * s18;
    const t17 = 0.003 * lim * s17, t18 = 0.003 * lim * s18;
    const moisTot = D < sansRed ? Math.max(0, moisEntre(D, sansRed)) : 0;
    const admissible = D >= sansRed || service(D) >= 20;
    const f = (taux) => Math.max(0, 1 - (taux / 100) * moisTot);
    const base = p91 * f(0.5) + p17 * f(0.25) + p18 * f(5 / 12);
    const temporaire = D < a65 ? t17 * f(0.25) + t18 * f(5 / 12) : 0;
    const reductionPct = moisTot && (p91 + p17 + p18) ? (1 - base / (p91 + p17 + p18)) * 100 : 0;
    return { sansRed, avecRed, a65, D, service: service(D), age: age(D), base, temporaire, reductionPct, moisTot, admissible, plafonne: salaire > RRMSQ.salaireMax2026, serviceRetenu: s91 + s17 + s18 };
  }
  function rendreRetraiteStats() {
    const el = $("#stats-contenu");
    $("#stats-periode").textContent = "Ma retraite";
    lireRet();
    const paie = etat.paie;
    if (!paie || !paie.date_entree) {
      el.innerHTML = `<div class="paie-vide"><p>Pour estimer votre retraite, indiquez d'abord votre date d'entrée dans <b>Mon compte › Paie et banques</b>.</p><button type="button" class="btn-principal" id="ret-aller">Configurer</button></div>`;
      $("#ret-aller").addEventListener("click", () => { $("#stats-voile").hidden = true; afficherVue("compte"); setTimeout(() => $("#rg-paie-bloc").scrollIntoView({ behavior: "smooth", block: "start" }), 250); });
      return;
    }
    const sal = salaireSQ(paie);
    const salaire = +ret.salaire || (sal ? sal.annuel : 0);
    const naiss = ret.naissance || "";
    const ajust = +ret.ajust || 0;
    let resultat = `<p class="vide">Inscrivez votre date de naissance pour voir votre estimation.</p>`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(naiss) && salaire > 0) {
      const r = estimerRetraite(paie.date_entree, naiss, salaire, ajust, ret.depart && /^\d{4}-\d{2}-\d{2}$/.test(ret.depart) ? ret.depart : null);
      const choisi = !!ret.depart;
      const ans = (x) => `${String(Math.floor(x))} ans${Math.round((x % 1) * 12) ? " " + Math.round((x % 1) * 12) + " mois" : ""}`;
      resultat = `
        <div class="stats-totaux">
          <div class="ts"><small>Retraite sans réduction</small><b>${esc(dateCourte(r.sansRed, true))}</b><span>à ${esc(ans(ansEntre(naiss, r.sansRed)))}</span></div>
          <div><small>Plus tôt, avec réduction</small><b>${r.avecRed && r.avecRed < r.sansRed ? esc(dateCourte(r.avecRed, true)) : "—"}</b><span>${r.avecRed && r.avecRed < r.sansRed ? "dès 20 ans de service" : "non applicable"}</span></div>
        </div>
        <div class="stats-ts-calc">
          <h4>Rente estimée ${choisi ? `si je pars le ${esc(dateCourte(r.D, true))}` : "à la date sans réduction"} <small>en dollars d'aujourd'hui</small></h4>
          ${!r.admissible ? `<p class="aide"><b>Pas de rente immédiate à cette date :</b> il faut au moins 20 ans de service pour une retraite anticipée. La rente serait différée.</p>` : `
          <dl class="vt-detail ts-resultat">
            <dt>Service reconnu</dt><dd>${esc(ans(r.serviceRetenu))}${r.service > RRMSQ.maxService ? " (max. 38)" : ""}</dd>
            <dt>Âge au départ</dt><dd>${esc(ans(r.age))}</dd>
            ${r.moisTot ? `<dt>Réduction (${r.moisTot} mois avant la date sans réduction)</dt><dd>− ${r.reductionPct.toFixed(1).replace(".", ",")} %</dd>` : ""}
            <dt>Rente de base</dt><dd>${dollarsTS(r.base)} / an</dd>
            ${r.temporaire ? `<dt>Rente temporaire jusqu'à 65 ans</dt><dd>${dollarsTS(r.temporaire)} / an</dd>` : ""}
            <dt class="total">Total avant 65 ans</dt><dd class="total">${dollarsTS(r.base + r.temporaire)} / an</dd>
            <dt>Soit environ par mois</dt><dd>${dollarsTS((r.base + r.temporaire) / 12)}</dd>
          </dl>
          <p class="aide">À 65 ans, la rente temporaire cesse et la rente est réduite par la coordination avec le Régime de rentes du Québec, que vous recevez alors. Votre relevé de Retraite Québec donne ce calcul.</p>`}
        </div>`;
    }
    el.innerHTML = `
      <div class="panneau ret-champs">
        <div class="paie-champs">
          <label><span>Date de naissance</span><input type="date" id="ret-naiss" value="${esc(naiss)}" max="${aujourdhuiISO()}"></label>
          <label><span>Date d'entrée (Mon compte)</span><input type="date" value="${esc(paie.date_entree)}" disabled></label>
          <label><span>Salaire moyen des 3 meilleures années ($)</span><input type="number" inputmode="numeric" min="20000" max="400000" id="ret-salaire" value="${Math.round(salaire) || ""}"></label>
          <label><span>Service ajouté ou retiré (années)</span><input type="number" inputmode="decimal" step="0.5" min="-20" max="20" id="ret-ajust" value="${ajust || ""}" placeholder="Rachat, absences…"></label>
          <label class="large"><span>Date de départ souhaitée (facultatif)</span><input type="date" id="ret-depart" value="${esc(ret.depart || "")}"></label>
        </div>
        <p class="aide">Votre date de naissance et ces réglages restent sur cet appareil seulement. Le salaire est prérempli avec votre salaire actuel${sal && !ret.salaire ? ` (${dollarsTS(sal.annuel)})` : ""} : remplacez-le par la moyenne de vos 3 meilleures années si vous la connaissez.</p>
      </div>
      ${resultat}
      <details class="panneau rc-form"><summary><b>Comment c'est calculé</b></summary>
        <ul class="aide ret-regles">
          <li><b>Sans réduction</b> dès 25 ans de service, au facteur 75 (âge + service) ou à 60 ans. Retraite obligatoire à 65 ans.</li>
          <li><b>Avec réduction</b> dès 20 ans de service : 5 % par année d'avance pour le service après 2017, 3 % par année (0,25 %/mois) pour 1992 à 2017, 6 % par année pour le service avant 1992. La réduction est permanente.</li>
          <li><b>Rente de base</b> : 2 % du salaire moyen des 3 meilleures années × années de service après 1991 (2,3 % sur les 4 meilleures années pour le service avant 1992), maximum 38 ans. Salaire admissible plafonné à ${dollarsTS(RRMSQ.salaireMax2026)} en 2026.</li>
          <li><b>Rente temporaire</b> : 0,3 % du salaire moyen × service après 1991, versée jusqu'à 65 ans.</li>
          <li><b>Cotisation</b> : ${String(RRMSQ.cotisation2026).replace(".", ",")} % du salaire en 2026, réduite après 30 ans de service, et plus aucune après 38 ans.</li>
        </ul>
        <p class="aide">Source : <a href="${RRMSQ.source}" target="_blank" rel="noopener">Retraite Québec, Le RRMSQ</a> (consulté en novembre 2026). L'estimation ne tient pas compte de l'indexation, des rachats et absences non inscrits, ni de la coordination avec le RRQ. <b>Seule Retraite Québec peut vous donner un calcul officiel</b> : consultez votre relevé de participation ou Mon dossier.</p>
      </details>`;
    const sauverEt = (k, val) => { ret[k] = val; sauverRet(); rendreRetraiteStats(); };
    $("#ret-naiss").addEventListener("change", (e) => sauverEt("naissance", e.target.value));
    $("#ret-salaire").addEventListener("change", (e) => sauverEt("salaire", Math.max(0, +e.target.value || 0) || null));
    $("#ret-ajust").addEventListener("change", (e) => sauverEt("ajust", Math.max(-20, Math.min(20, +String(e.target.value).replace(",", ".") || 0))));
    $("#ret-depart").addEventListener("change", (e) => sauverEt("depart", e.target.value || null));
  }

  /* ---------------- Échanges de quarts au poste ---------------- */
  let echanges = [];
  // Échanges de quarts : retirés le 10 décembre 2026
  const ECHANGES_OFFERTS = false;
  async function chargerEchanges() {
    if (!ECHANGES_OFFERTS) { echanges = []; return; }
    if (hr.vue || !etat.profil) return;
    const { data, error } = await sb.rpc("liste_echanges");
    if (error) return;
    echanges = data || [];
    const moi = etat.profil.id, auj = aujourdhuiISO();
    const offerts = echanges.filter((e) => e.offreur !== moi && e.statut === "offert" && e.jour >= auj);
    const miens = echanges.filter((e) => e.offreur === moi || e.preneur === moi);
    const libelle = (e) => `${QUARTS[e.code] ? QUARTS[e.code].nom : e.code} · ${new Date(e.jour + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" })}${e.debut ? ` · ${e.debut}–${e.fin}` : ""}`;
    $("#hr-echanges-nb").textContent = offerts.length || ""; $("#hr-echanges-nb").hidden = !offerts.length;
    $("#ech-offerts").innerHTML = !etat.profil.unite ? `<li class="vide-petit">Indiquez votre unité ou votre poste dans Mon compte pour échanger des quarts.</li>`
      : offerts.length ? offerts.map((e) => `<li><span><b>${esc(libelle(e))}</b><small class="qui">${pastille(e.offreur, e.offreur_nom)}<span>Offert par ${esc(e.offreur_nom)}${e.note ? " · " + esc(e.note) : ""}</span></small></span>
        <button class="btn-ok petit" data-prendre="${e.id}">Prendre</button></li>`).join("")
      : `<li class="vide-petit">Aucun quart offert à votre poste pour le moment.</li>`;
    $("#ech-miens").innerHTML = miens.length ? miens.map((e) => `<li><span><b>${esc(libelle(e))}</b><small class="qui">${
      e.offreur !== moi ? `${pastille(e.offreur, e.offreur_nom)}<span>Pris de ${esc(e.offreur_nom)} ✅</span>` : e.statut === "pris" ? `${pastille(e.preneur, e.preneur_nom)}<span>Pris par ${esc(e.preneur_nom)} ✅</span>` : "En attente d'un preneur"}</small></span>
      ${e.offreur === moi && e.statut === "offert" ? `<button class="btn-danger petit" data-retirer-offre="${e.id}">Retirer</button>` : ""}</li>`).join("")
      : `<li class="vide-petit">Vous n'avez offert ni pris aucun quart.</li>`;
    hydraterPastilles($("#ech-offerts")); hydraterPastilles($("#ech-miens"));
    $$("[data-prendre]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      b.disabled = true;
      const { error } = await sb.rpc("prendre_quart", { p_id: b.dataset.prendre });
      if (error) { toast(traduireErreur(error)); chargerEchanges(); return; }
      toast("Quart pris : il est ajouté à votre horaire");
      hr.chargé = false; await initHoraire();
    }));
    $$("[data-retirer-offre]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("echanges_quarts").update({ statut: "annule" }).eq("id", b.dataset.retirerOffre);
      if (error) return toast(traduireErreur(error));
      toast("Offre retirée"); chargerEchanges();
    }));
  }
  let offreJour = null;
  function ouvrirOffre(isoChoisi) {
    if (!ECHANGES_OFFERTS) return;
    if (!etat.profil.unite) return toast("Indiquez votre unité ou votre poste dans Mon compte pour offrir un quart");
    const auj = aujourdhuiISO(), deja = new Set(echanges.filter((e) => e.offreur === etat.profil.id && e.statut !== "annule").map((e) => e.jour));
    const choix = Array.from({ length: 14 }, (_, i) => ajoutJours(auj, i))
      .map((iso) => ({ iso, q: quartDu(iso, hr) }))
      .filter((x) => ["J", "S", "N", "X"].includes(x.q.code) && !deja.has(x.iso));
    if (isoChoisi && !choix.some((x) => x.iso === isoChoisi)) return toast(deja.has(isoChoisi) ? "Ce quart est déjà offert" : "Seuls les quarts des 14 prochains jours peuvent être offerts");
    offreJour = isoChoisi || (choix[0] && choix[0].iso) || null;
    $("#offre-choix").innerHTML = choix.length ? choix.map((x) => `<button type="button" class="q q-${esc(x.q.code)}" data-offre-jour="${x.iso}" aria-pressed="${x.iso === offreJour}">
      <b>${esc(new Date(x.iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" }))}</b>
      <span>${esc(QUARTS[x.q.code].nom)}${heuresJour(x.q.code, x.iso, hr) ? " · " + esc(heuresDe(x.q.code, hr, x.iso)) : ""}</span></button>`).join("")
      : `<p class="vide">Aucun quart à offrir dans les 14 prochains jours.</p>`;
    $$("[data-offre-jour]").forEach((b) => b.addEventListener("click", () => { offreJour = b.dataset.offreJour; $$("[data-offre-jour]").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }));
    $("#offre-ok").hidden = !choix.length;
    $("#offre-note").value = "";
    $("#offre-voile").hidden = false;
  }
  $("#hr-offrir").addEventListener("click", () => ouvrirOffre());
  $("#ech-offrir").addEventListener("click", () => ouvrirOffre());
  $("#offre-fermer").addEventListener("click", () => ($("#offre-voile").hidden = true));
  $("#offre-voile").addEventListener("click", (e) => { if (e.target.id === "offre-voile") e.target.hidden = true; });
  $("#offre-ok").addEventListener("click", async () => {
    if (!offreJour) return toast("Choisissez un quart");
    const q = quartDu(offreJour, hr), h = heuresJour(q.code, offreJour, hr);
    const btn = $("#offre-ok"); btn.disabled = true;
    const { error } = await sb.from("echanges_quarts").insert({ jour: offreJour, code: q.code, debut: h ? h[0] : null, fin: h ? h[1] : null, note: $("#offre-note").value.trim() || null });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    $("#offre-voile").hidden = true;
    $("#hr-echanges").open = true;
    toast("Quart offert : vos collègues du poste sont avisés");
    chargerEchanges();
  });

  /* ---------------- Réglages de l'horaire : rappel avant les quarts, 2e calendrier ---------------- */
  function majReglagesHoraire() {
    $("#rg-rappel-quart").value = etat.profil && etat.profil.rappel_quart_min ? String(etat.profil.rappel_quart_min) : "";
    chargerMonHoraire().then(() => {
      $("#rg-conjoint").checked = !!hr.conj;
      $("#rg-conjoint-nom").hidden = !hr.conj;
      $("#rg-conjoint-nom").value = hr.conj ? hr.conj.nom : "";
    }).catch(() => {});
  }
  $("#rg-rappel-quart").addEventListener("change", async (e) => {
    const v = e.target.value ? Number(e.target.value) : null;
    const { error } = await sb.rpc("regler_rappel_quart", { p_min: v });
    if (error) { toast(traduireErreur(error)); return majReglagesHoraire(); }
    etat.profil.rappel_quart_min = v;
    toast(v ? `Rappel ${e.target.selectedOptions[0].textContent.toLowerCase()} chaque quart` : "Rappel des quarts désactivé");
    if (v && !(await verifierAbonnementSilencieux())) setTimeout(() => toast("Activez aussi les notifications ci-dessus pour recevoir les rappels"), 2600);
  });
  $("#rg-conjoint").addEventListener("change", async (e) => {
    await chargerMonHoraire();
    if (e.target.checked) {
      hr.conj = hr.conj || { nom: "Conjoint·e", config: null, exceptions: {} };
    } else {
      if (hr.conj && hr.conj.config && !confirm(`Supprimer le calendrier de ${hr.conj.nom} ? Sa rotation et ses exceptions seront effacées.`)) { e.target.checked = true; return; }
      hr.conj = null; hr.cible = "moi";
    }
    try { await sauverHoraire(); } catch (err) { toast(traduireErreur(err)); }
    majReglagesHoraire();
    toast(e.target.checked ? "Deuxième calendrier ajouté dans Horaire" : "Deuxième calendrier retiré");
  });
  $("#rg-conjoint-nom").addEventListener("change", async (e) => {
    if (!hr.conj) return;
    hr.conj.nom = e.target.value.trim() || "Conjoint·e";
    try { await sauverHoraire(); toast("Nom enregistré"); } catch (err) { toast(traduireErreur(err)); }
  });

  /* ---------------- Administration : modèles d'horaire ---------------- */
  async function rendreModelesAdmin() {
    if (!estAdmin()) return;
    const liste = await chargerModelesAdmin();
    $("#adm-modeles").innerHTML = liste.length ? liste.map((m) => `<li><span><b>${esc(m.nom)}</b><small>${esc(m.corps || "Tous les corps")} · cycle de ${m.cycle.length} jours${m.hybride ? " · hybride" : ""} · ${esc(m.cycle.join(""))}</small></span>
      <button class="btn-danger petit" data-suppr-modele="${m.id}">Retirer</button></li>`).join("") : `<li class="vide-petit">Aucun modèle publié.</li>`;
    $$("[data-suppr-modele]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error } = await sb.from("modeles_rotation").delete().eq("id", b.dataset.supprModele);
      if (error) return toast(traduireErreur(error));
      toast("Modèle retiré"); rendreModelesAdmin();
    }));
  }
  $("#adm-modele-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nom = $("#adm-modele-nom").value.trim();
    if (!nom) return $("#adm-modele-nom").focus();
    await chargerMonHoraire();
    if (!hr.config) return toast("Configurez d'abord votre propre rotation dans Horaire, puis publiez-la ici");
    const { error } = await sb.from("modeles_rotation").insert({ nom, cycle: hr.config.cycle, heures: hr.config.heures || null, hybride: !!hr.config.hybride, corps: $("#adm-modele-corps").value || null });
    if (error) return toast(traduireErreur(error));
    $("#adm-modele-nom").value = ""; toast("Modèle publié pour tous"); rendreModelesAdmin();
  });


  /* ---------------- Communauté : Forum par corps de police ---------------- */
  const quand = (d) => {
    const x = new Date(d), s = (Date.now() - x) / 1000;
    if (s < 60) return "à l'instant";
    if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
    if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
    return x.toLocaleDateString("fr-CA", { day: "numeric", month: "short", year: x.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  };
  const forum = { sujets: [], ouvert: null };
  async function initForum() {
    $("#forum-corps").textContent = estAdmin() ? (etat.corpsAdmin ? `${etat.corpsAdmin} · vue administrateur` : "Tous les corps · vue administrateur") : (etat.profil.corps_police || "Votre corps de police");
    montrerFil(false);
    const { data, error } = await sb.rpc("forum_liste_v2");
    if (error) { $("#forum-sujets").innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    forum.sujets = (data || []).filter((x) => corpsVisible(x.corps));
    $("#forum-sujets").innerHTML = forum.sujets.length ? forum.sujets.map((x) => `
      <button type="button" class="forum-ligne" data-sujet="${x.id}">
        <b>${esc(x.titre)}</b>
        <span class="forum-extrait">${esc(x.contenu.slice(0, 140))}</span>
        <small class="qui">${pastille(x.auteur, x.auteur_nom)}<span>${esc(x.auteur_nom)} · ${esc(quand(x.cree_le))}${estAdmin() ? " · " + esc(x.corps) : ""}</span></small>
        <i>${x.nb_reponses} réponse${x.nb_reponses > 1 ? "s" : ""}</i>
      </button>`).join("") : `<p class="vide">Aucune discussion pour le moment. Lancez la première !</p>`;
    $$("[data-sujet]").forEach((b) => b.addEventListener("click", () => ouvrirSujet(b.dataset.sujet)));
    hydraterPastilles($("#forum-sujets"));
  }
  function montrerFil(v) { $("#forum-liste-vue").hidden = v; $("#forum-fil-vue").hidden = !v; }
  $("#forum-nouveau").addEventListener("click", () => { $("#forum-form").hidden = false; $("#forum-nouveau").hidden = true; $("#forum-titre").focus(); });
  $("#forum-annuler").addEventListener("click", () => { $("#forum-form").hidden = true; $("#forum-nouveau").hidden = false; });
  $("#forum-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const titre = $("#forum-titre").value.trim(), contenu = $("#forum-contenu").value.trim();
    if (titre.length < 3) return toast("Donnez un titre d'au moins 3 caractères");
    if (!contenu) return toast("Écrivez votre message");
    const { error } = await sb.from("forum_sujets").insert({ titre, contenu, corps: (estAdmin() && etat.corpsAdmin) || (etat.profil.corps_police || "").trim() || "Sans corps" });
    if (error) return toast(traduireErreur(error));
    $("#forum-titre").value = ""; $("#forum-contenu").value = "";
    $("#forum-form").hidden = true; $("#forum-nouveau").hidden = false;
    toast("Sujet publié"); initForum();
  });
  async function ouvrirSujet(id) {
    const x = forum.sujets.find((y) => y.id === id);
    if (!x) return;
    forum.ouvert = x;
    montrerFil(true);
    $("#vue-forum").scrollTo(0, 0);
    $("#forum-sujet").innerHTML = `<h3>${esc(x.titre)}</h3><small class="ref qui">${pastille(x.auteur, x.auteur_nom, "petit")}<span>${esc(x.auteur_nom)} · ${esc(quand(x.cree_le))}</span></small>
      <div class="msg-texte">${esc(x.contenu)}</div>
      <div class="fc-ligne">${x.est_moi || estAdmin() ? `<button class="lien rouge" data-suppr-sujet>Supprimer le sujet</button>` : ""}${!x.est_moi ? `<button class="lien" data-signaler="sujet" data-cible="${x.id}">Signaler à l'administrateur</button>` : ""}</div>`;
    const sup = $("[data-suppr-sujet]", $("#forum-sujet"));
    if (sup) sup.addEventListener("click", async () => {
      if (!sup.dataset.arme) { sup.dataset.arme = "1"; sup.textContent = "Toucher encore pour supprimer"; return; }
      const { error } = await sb.from("forum_sujets").delete().eq("id", x.id);
      if (error) return toast(traduireErreur(error));
      toast("Sujet supprimé"); initForum();
    });
    brancherSignalements($("#forum-sujet"), x.contenu);
    hydraterPastilles($("#forum-sujet"));
    await chargerReponses();
  }
  async function chargerReponses() {
    const x = forum.ouvert;
    const { data, error } = await sb.rpc("forum_reponses_liste_v2", { p_sujet: x.id });
    if (error) return toast(traduireErreur(error));
    $("#forum-reponses").innerHTML = (data || []).length ? data.map((r) => `
      <div class="forum-rep ${r.est_moi ? "moi" : ""}"><small class="qui">${pastille(r.auteur, r.auteur_nom)}<span><b>${esc(r.auteur_nom)}</b> · ${esc(quand(r.cree_le))}</span></small><div class="msg-texte">${esc(r.contenu)}</div>
        <div class="fc-ligne">${r.est_moi || estAdmin() ? `<button class="lien rouge" data-suppr-rep="${r.id}">Supprimer</button>` : ""}${!r.est_moi ? `<button class="lien" data-signaler="reponse" data-cible="${r.id}" data-extrait="${esc(r.contenu.slice(0, 200))}">Signaler</button>` : ""}</div></div>`).join("")
      : `<p class="aide">Aucune réponse pour le moment.</p>`;
    $$("[data-suppr-rep]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error } = await sb.from("forum_reponses").delete().eq("id", b.dataset.supprRep);
      if (error) return toast(traduireErreur(error));
      chargerReponses();
    }));
    brancherSignalements($("#forum-reponses"));
    hydraterPastilles($("#forum-reponses"));
  }
  function brancherSignalements(racine, extraitParDefaut = "") {
    $$("[data-signaler]", racine).forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer le signalement"; return; }
      b.disabled = true;
      const { error } = await sb.from("signalements").insert({ type: b.dataset.signaler, cible: b.dataset.cible, extrait: (b.dataset.extrait || extraitParDefaut).slice(0, 300) });
      if (error) { b.disabled = false; return toast(traduireErreur(error)); }
      b.textContent = "Signalé ✓";
      toast("L'administrateur a été avisé et examinera la publication");
    }));
  }
  $("#forum-retour").addEventListener("click", () => initForum());
  $("#forum-rep-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const contenu = $("#forum-rep").value.trim();
    if (!contenu || !forum.ouvert) return;
    const { error } = await sb.from("forum_reponses").insert({ sujet_id: forum.ouvert.id, contenu });
    if (error) return toast(traduireErreur(error));
    $("#forum-rep").value = "";
    chargerReponses();
  });
  $("#forum-rep").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = Math.min(140, e.target.scrollHeight) + "px"; });


  /* ---------------- Feuille de poste (photo ou PDF partagé entre les membres d'un même poste) ---------------- */
  const fp = { donnees: null, url: null, zoom: 1 };
  // Version web de la feuille (créée avec Claude) : désactivée pour tout le monde pour le moment. Mettre true pour la réactiver.
  const FEUILLE_WEB_ACTIVE = false;
  const SEAU_FEUILLES = "feuilles-poste";
  // La feuille est gardée sur l'appareil : elle n'est téléchargée de nouveau que lorsqu'elle change (moins de données, affichage instantané)
  const CACHE_FEUILLE = "pm-feuille-poste";
  async function blobFeuille(chemin) {
    const cle = new Request(`${location.origin}/__feuille/${encodeURIComponent(chemin)}`);
    let cache = null;
    try { cache = await caches.open(CACHE_FEUILLE); const r = await cache.match(cle); if (r) return await r.blob(); } catch { cache = null; }
    const { data: signe, error } = await sb.storage.from(SEAU_FEUILLES).createSignedUrl(chemin, 600);
    if (error || !signe) throw new Error("La feuille n'a pas pu être chargée. Réessayez dans un instant.");
    const r = await fetch(signe.signedUrl);
    if (!r.ok) throw new Error("La feuille n'a pas pu être chargée. Réessayez dans un instant.");
    const blob = await r.blob();
    if (cache) {
      try {
        for (const k of await cache.keys()) await cache.delete(k); // une seule feuille gardée : la plus récente
        await cache.put(cle, new Response(blob, { headers: { "Content-Type": blob.type || "application/octet-stream" } }));
      } catch { /* facultatif */ }
    }
    return blob;
  }
  async function viderCacheFeuille() { try { await caches.delete(CACHE_FEUILLE); } catch { /* facultatif */ } }
  function ouvrirAvertFeuille() { $("#fp-voile").hidden = false; $("#fp-compris").focus({ preventScroll: true }); $("#fp-voile .avert-carte").scrollTop = 0; }
  $("#fp-compris").addEventListener("click", () => { $("#fp-voile").hidden = true; });
  $("#fp-quitter").addEventListener("click", () => { $("#fp-voile").hidden = true; afficherVue("accueil"); });
  $("#fp-revoir").addEventListener("click", ouvrirAvertFeuille);
  $("#fp-confirme").addEventListener("change", (e) => { $("#fp-choisir").disabled = !e.target.checked; });
  $("#fp-choisir").addEventListener("click", () => $("#fp-fichier").click());
  $("#fp-fichier").addEventListener("change", envoyerFeuille);

  function initFeuille() {
    ouvrirAvertFeuille(); // l'avertissement s'affiche à chaque entrée dans la page
    chargerFeuille();
  }
  async function chargerFeuille() {
    const p = etat.profil;
    $("#fp-poste").textContent = p.unite ? [p.unite, p.corps_police].filter(Boolean).join(" · ") : "Aucun poste indiqué";
    $("#fp-confirme").checked = false; $("#fp-choisir").disabled = true;
    $("#fp-envoi").hidden = !p.unite; $("#fp-claude").hidden = !p.unite || !FEUILLE_WEB_ACTIVE;
    if (estAdmin()) chargerFeuillesAdmin();
    if (!p.unite) {
      $("#fp-contenu").innerHTML = `<div class="panneau fp-vide"><b>Aucun poste indiqué</b><span>Indiquez votre unité ou votre poste dans Mon compte pour voir et partager la feuille de votre poste.</span><button type="button" class="btn-secondaire" data-menu-compte>Ouvrir Mon compte</button></div>`;
      $("[data-menu-compte]").addEventListener("click", () => afficherVue("compte"));
      return;
    }
    $("#fp-contenu").innerHTML = `<p class="etat">Chargement de la feuille…</p>`;
    const { data, error } = await sb.rpc("feuille_poste_v2");
    if (error) { $("#fp-contenu").innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    fp.donnees = (data && data[0]) || null;
    fp.zoom = 1;
    rendreFeuille();
  }
  async function rendreFeuille() {
    const el = $("#fp-contenu"), f = fp.donnees;
    const aPhoto = !!(f && f.chemin), aWeb = FEUILLE_WEB_ACTIVE && !!(f && f.donnees);
    $("#fp-envoi-titre").textContent = aPhoto ? "Remplacer la photo de la feuille" : "Ajouter la photo de la feuille de votre poste";
    if (!aPhoto && !aWeb) {
      el.innerHTML = `<div class="panneau fp-vide"><b>Votre poste n'a pas encore de feuille</b><span>Ajoutez-en une ci-dessous : elle sera visible par tous les membres approuvés de votre poste.</span></div>`;
      return;
    }
    if (!fp.mode || (fp.mode === "web" && !aWeb) || (fp.mode === "photo" && !aPhoto)) fp.mode = aWeb ? "web" : "photo";
    el.innerHTML = (aPhoto && aWeb ? `<div class="segmente fp-modes" role="radiogroup" aria-label="Affichage de la feuille">
        <button type="button" role="radio" data-fp-mode="web" aria-checked="${fp.mode === "web"}">Version web</button>
        <button type="button" role="radio" data-fp-mode="photo" aria-checked="${fp.mode === "photo"}">Photo</button></div>` : "") + `<div id="fp-zone"></div>`;
    $$("[data-fp-mode]", el).forEach((b) => b.addEventListener("click", () => { fp.mode = b.dataset.fpMode; rendreFeuille(); }));
    if (fp.mode === "web") rendreWeb($("#fp-zone"), f); else await rendrePhoto($("#fp-zone"));
  }
  function rendreWeb(zone, f) {
    zone.innerHTML = `<div class="panneau fpw">
      <div class="fp-barre"><small class="ref">Version web · mise à jour ${esc(quand(f.donnees_le))} par ${esc(f.donnees_par_nom)}</small></div>
      ${htmlFeuilleWeb(filtrerAffichage(f.donnees))}
      <div class="fc-ligne">${estAdmin() ? "" : `<button type="button" class="lien" id="fp-signaler-web">Signaler à l'administrateur</button>`}<button type="button" class="lien rouge" id="fp-retirer-web">Retirer la version web</button></div>
    </div>`;
    const sig = $("#fp-signaler-web");
    if (sig) sig.addEventListener("click", () => signalerFeuille(sig, f));
    const ret = $("#fp-retirer-web");
    ret.addEventListener("click", async () => {
      if (!ret.dataset.arme) { ret.dataset.arme = "1"; ret.textContent = "Toucher encore pour retirer la version web"; return; }
      const { error } = await sb.rpc("feuille_poste_donnees_retirer", {});
      if (error) return toast(traduireErreur(error));
      toast("Version web retirée"); chargerFeuille();
    });
  }
  async function signalerFeuille(sig, f) {
    if (!sig.dataset.arme) { sig.dataset.arme = "1"; sig.textContent = "Confirmer le signalement"; return; }
    sig.disabled = true;
    const { error } = await sb.from("signalements").insert({ type: "feuille", cible: null, extrait: `Feuille de poste de ${f.unite}${etat.profil.corps_police ? " (" + etat.profil.corps_police + ")" : ""}`.slice(0, 300), raison: "Elle pourrait contenir un élément interdit (code d'accès, fréquence radio, numéro interne ou renseignement sur une personne)." });
    if (error) { sig.disabled = false; return toast(traduireErreur(error)); }
    sig.textContent = "Signalé ✓"; toast("L'administrateur a été avisé et vérifiera la feuille");
  }
  async function rendrePhoto(el) {
    const f = fp.donnees;
    el.innerHTML = `<p class="etat">Chargement de la feuille…</p>`;
    try {
      const blob = await blobFeuille(f.chemin);
      if (fp.url) URL.revokeObjectURL(fp.url);
      fp.url = URL.createObjectURL(blob);
    } catch (err) { el.innerHTML = `<p class="vide">${esc(err.message)}</p>`; return; }
    const image = f.type === "image";
    el.innerHTML = `<div class="panneau fp-vue">
      <div class="fp-barre">
        <small class="ref">Mise à jour ${esc(quand(f.ajoute_le))} par ${esc(f.ajoute_par_nom)}</small>
        <span class="fp-outils">${image ? `<button type="button" class="btn-icone" data-fp-zoom="-1" aria-label="Réduire">−</button><b class="fp-pc" id="fp-pc">100 %</b><button type="button" class="btn-icone" data-fp-zoom="1" aria-label="Agrandir">+</button>` : ""}
          <a class="btn-secondaire petit" href="${esc(fp.url)}" target="_blank" rel="noopener">Ouvrir</a></span>
      </div>
      ${image ? `<div class="fp-cadre" id="fp-cadre"><img id="fp-img" src="${esc(fp.url)}" alt="Feuille de poste de ${esc(f.unite)}"></div><p class="aide fp-astuce">Touchez deux fois la feuille pour l'agrandir, puis glissez pour vous déplacer.</p>`
        : `<div class="fp-pdf"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l6 6v14H6zM14 2v6h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><text x="12.5" y="18" text-anchor="middle" font-size="5.5" font-weight="700" fill="currentColor">PDF</text></svg><b>Feuille en PDF</b><a class="btn-principal" href="${esc(fp.url)}" target="_blank" rel="noopener">Ouvrir le PDF</a></div>`}
      <div class="fc-ligne">${estAdmin() ? "" : `<button type="button" class="lien" id="fp-signaler">Signaler à l'administrateur</button>`}<button type="button" class="lien rouge" id="fp-retirer">Retirer la photo</button></div>
    </div>`;
    if (image) {
      const img = $("#fp-img", el), cadre = $("#fp-cadre", el);
      if (!img || !cadre) return; // affichage remplacé entre-temps
      const appliquer = () => { img.style.width = fp.zoom * 100 + "%"; const pc = $("#fp-pc", el); if (pc) pc.textContent = Math.round(fp.zoom * 100) + " %"; cadre.classList.toggle("zoom", fp.zoom > 1); };
      $$("[data-fp-zoom]", el).forEach((b) => b.addEventListener("click", () => { fp.zoom = Math.min(4, Math.max(1, fp.zoom + 0.5 * Number(b.dataset.fpZoom))); appliquer(); }));
      img.addEventListener("dblclick", (e) => {
        const r = img.getBoundingClientRect(), fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
        fp.zoom = fp.zoom > 1 ? 1 : 2.5; appliquer();
        cadre.scrollLeft = fx * img.offsetWidth - cadre.clientWidth / 2; cadre.scrollTop = fy * img.offsetHeight - cadre.clientHeight / 2;
      });
      appliquer();
    }
    const sig = $("#fp-signaler", el);
    if (sig) sig.addEventListener("click", () => signalerFeuille(sig, f));
    const ret = $("#fp-retirer", el);
    if (ret) ret.addEventListener("click", async () => {
      if (!ret.dataset.arme) { ret.dataset.arme = "1"; ret.textContent = "Toucher encore pour retirer la photo du poste"; return; }
      ret.disabled = true;
      const { data: ancien, error } = await sb.rpc("feuille_poste_retirer", {});
      if (error) { ret.disabled = false; return toast(traduireErreur(error)); }
      if (ancien) await sb.storage.from(SEAU_FEUILLES).remove([ancien]);
      viderCacheFeuille();
      toast("Photo retirée"); chargerFeuille();
    });
  }
  // Photo : redimensionnée (2600 px max.) et recréée en JPEG, ce qui retire la position GPS et les données de l'appareil
  function reduireFeuille(fichier, max = 2600) {
    return new Promise((ok, ko) => {
      const img = new Image();
      img.onload = () => {
        const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * r); c.height = Math.round(img.naturalHeight * r);
        const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
        c.toBlob((b) => (b ? ok(b) : ko(new Error("Image illisible"))), "image/jpeg", 0.86);
        URL.revokeObjectURL(img.src);
      };
      img.onerror = () => ko(new Error("Cette photo n'est pas lisible. Essayez en JPEG ou en PNG."));
      img.src = URL.createObjectURL(fichier);
    });
  }
  async function envoyerFeuille(e) {
    const fichier = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!fichier) return;
    if (!$("#fp-confirme").checked) return toast("Cochez d'abord la confirmation");
    const pdf = fichier.type === "application/pdf" || /\.pdf$/i.test(fichier.name);
    if (!pdf && !/^image\//.test(fichier.type)) return toast("Choisissez une photo ou un PDF");
    if (pdf && fichier.size > 10 * 1024 * 1024) return toast("Le PDF dépasse 10 Mo");
    const b = $("#fp-choisir");
    b.disabled = true; b.textContent = "Envoi en cours…";
    let chemin = null;
    try {
      const contenu = pdf ? fichier : await reduireFeuille(fichier);
      const { data: cle, error: eCle } = await sb.rpc("feuille_poste_cle");
      if (eCle) throw eCle;
      if (!cle) throw new Error("Indiquez votre unité ou votre poste dans Mon compte pour partager une feuille de poste.");
      chemin = `${cle}/${crypto.randomUUID()}.${pdf ? "pdf" : "jpg"}`;
      const { error: eEnvoi } = await sb.storage.from(SEAU_FEUILLES).upload(chemin, contenu, { contentType: pdf ? "application/pdf" : "image/jpeg", upsert: false });
      if (eEnvoi) { chemin = null; throw eEnvoi; }
      const { data: ancien, error: ePub } = await sb.rpc("feuille_poste_publier", { p_chemin: chemin, p_type: pdf ? "pdf" : "image" });
      if (ePub) throw ePub;
      chemin = null;
      if (ancien) await sb.storage.from(SEAU_FEUILLES).remove([ancien]);
      toast("Feuille publiée pour votre poste");
      chargerFeuille();
    } catch (err) {
      if (chemin) await sb.storage.from(SEAU_FEUILLES).remove([chemin]);
      toast(traduireErreur(err));
    } finally {
      b.textContent = "Choisir une photo ou un PDF";
      $("#fp-confirme").checked = false; b.disabled = true;
    }
  }

  /* Version web de la feuille : Claude (compte gratuit du membre) lit la photo et renvoie un JSON uniforme */
  const CONSIGNE_FEUILLE = `Tu transcris la photo jointe d'une feuille aide-mémoire de poste de police (Québec) pour l'application Police Management.

Règles :
1. Réponds UNIQUEMENT avec un objet JSON valide, sans aucun texte avant ou après.
2. Recopie fidèlement, n'invente rien. Si un élément est illisible, écris "?".
3. N'INCLUS JAMAIS, même s'ils sont sur la photo : codes d'accès (porte, barrière, guérite, cadenas, alarme, clés), mots de passe, fréquences ou canaux radio (ex. RITP, RENIR), numéros de téléphone internes ou non publics (urgence du poste, détention, lignes directes, cellulaires personnels), renseignements sur des personnes, et le tableau des vitesses ou des amendes (déjà dans l'application). Inscris seulement le nom de ce que tu as omis dans "exclus".
4. Regroupe le contenu dans ces sections, avec ces titres exacts, si elles s'appliquent : "Tribunaux et poursuivants", "Postes de police", "Numéros utiles", "Remorqueurs", "Codes de lieux", "Limites de territoire", "Autres". Mets les repères kilométriques dans "reperes_km".

Format :
{"poste":"nom du poste ou de la région","maj":"date de mise à jour inscrite, ou null","sections":[{"titre":"Postes de police","type":"tableau","colonnes":["Poste","Code","Téléphone"],"lignes":[["SQ Roberval","PQ40256","418-275-0433"]]},{"titre":"Numéros utiles","type":"liste","elements":[{"libelle":"SAAQ Police","valeur":"418-643-5482"}]}],"reperes_km":[{"route":"167","km":"274","lieu":"Lac Bordeleau"}],"exclus":["Codes de porte","Fréquences radio"]}`;
  const MOTIF_INTERDIT = /(codes?\s+(de\s+)?(porte|d'?acc[eè]s|alarme|barri[eè]re|cadenas|gu[ée]rite)|fr[ée]quences?|\bradio\b|\bcanal\b|\bRITP\b|\bRENIR\b|gu[ée]rite|mots?\s+de\s+passe|urgence\s+poste|#\s?\d{3,})/i;
  const txt = (v, max = 200) => (v === null || v === undefined ? "" : String(v)).replace(/\s+/g, " ").trim().slice(0, max);
  function nettoyerFeuille(brut) {
    let d;
    const m = String(brut || "").match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Je ne trouve pas la réponse de Claude. Copiez toute sa réponse (le bloc qui commence par « { »).");
    try { d = JSON.parse(m[0]); } catch { throw new Error("La réponse de Claude est incomplète. Demandez-lui : « Redonne seulement le JSON complet », puis recopiez."); }
    const retires = [];
    let lignesRetirees = 0;
    const sections = (Array.isArray(d.sections) ? d.sections : []).slice(0, 30).map((sec) => {
      const titre = txt(sec && sec.titre, 80) || "Autres";
      if (MOTIF_INTERDIT.test(titre)) { retires.push(titre); return null; }
      if (sec.type === "tableau") {
        const colonnes = (Array.isArray(sec.colonnes) ? sec.colonnes : []).slice(0, 10).map((c) => txt(c, 60));
        const lignes = (Array.isArray(sec.lignes) ? sec.lignes : []).slice(0, 250).map((l) => (Array.isArray(l) ? l : [l]).slice(0, 10).map((c) => txt(c)))
          .filter((l) => { const bad = MOTIF_INTERDIT.test(l.join(" ")); if (bad) lignesRetirees++; return !bad && l.some(Boolean); });
        return lignes.length ? { titre, type: "tableau", colonnes, lignes } : null;
      }
      const elements = (Array.isArray(sec.elements) ? sec.elements : []).slice(0, 250).map((e) => ({ libelle: txt(e && e.libelle, 120), valeur: txt(e && e.valeur) }))
        .filter((e) => { const bad = MOTIF_INTERDIT.test(e.libelle + " " + e.valeur); if (bad) lignesRetirees++; return !bad && (e.libelle || e.valeur); });
      return elements.length ? { titre, type: "liste", elements } : null;
    }).filter(Boolean);
    const reperes_km = (Array.isArray(d.reperes_km) ? d.reperes_km : []).slice(0, 500)
      .map((r) => ({ route: txt(r && r.route, 20), km: txt(r && r.km, 12), lieu: txt(r && r.lieu, 120) }))
      .filter((r) => (r.km || r.lieu) && !MOTIF_INTERDIT.test(r.lieu));
    const exclus = [...new Set([...(Array.isArray(d.exclus) ? d.exclus : []).slice(0, 20).map((x) => txt(x, 80)), ...retires])].filter(Boolean);
    if (!sections.length && !reperes_km.length) throw new Error("La réponse de Claude ne contient aucune donnée utilisable.");
    return { donnees: { poste: txt(d.poste, 120), maj: txt(d.maj, 40) || null, sections, reperes_km, exclus }, lignesRetirees, sectionsRetirees: retires.length };
  }
  // À l'affichage aussi, on retire tout élément interdit (au cas où une feuille aurait été publiée autrement)
  const filtrerAffichage = (d) => { try { return nettoyerFeuille(JSON.stringify(d)).donnees; } catch { return d; } };
  const avecTel = (v) => esc(v).replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/g, (t) => `<a href="tel:${t.replace(/[^\d+]/g, "")}">${t}</a>`);
  function htmlFeuilleWeb(d) {
    if (!d) return "";
    const tete = `<div class="fpw-tete"><b>${esc(d.poste || "Feuille de poste")}</b>${d.maj ? `<small>Feuille d'origine : ${esc(d.maj)}</small>` : ""}</div>`;
    const sections = (d.sections || []).map((sec) => `<section class="fpw-sec"><h4>${esc(sec.titre)}</h4>${sec.type === "tableau"
      ? `<div class="table-defile"><table class="fpw-table">${(sec.colonnes || []).some(Boolean) ? `<thead><tr>${sec.colonnes.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>` : ""}<tbody>${sec.lignes.map((l) => `<tr>${l.map((c) => `<td>${avecTel(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : `<dl class="fpw-liste">${sec.elements.map((e) => `<div><dt>${esc(e.libelle)}</dt><dd>${avecTel(e.valeur)}</dd></div>`).join("")}</dl>`}</section>`).join("");
    const routes = {};
    (d.reperes_km || []).forEach((r) => (routes[r.route || "—"] = routes[r.route || "—"] || []).push(r));
    const km = Object.keys(routes).length ? `<section class="fpw-sec"><h4>Repères kilométriques</h4>${Object.entries(routes).map(([route, l]) => `<h5>${/^\d/.test(route) ? "Route " : ""}${esc(route)}</h5><ul class="fpw-km">${l.map((r) => `<li><b>km ${esc(r.km)}</b><span>${esc(r.lieu)}</span></li>`).join("")}</ul>`).join("")}</section>` : "";
    const exclus = (d.exclus || []).length ? `<p class="fpw-exclus">Laissé de côté par sécurité : ${d.exclus.map(esc).join(", ")}.</p>` : "";
    return tete + sections + km + exclus;
  }
  $("#fp-ouvrir-claude").addEventListener("click", async () => {
    await copier(CONSIGNE_FEUILLE);
    window.open(lienClaude(CONSIGNE_FEUILLE), "_blank", "noopener");
  });
  $("#fp-copier-consigne").addEventListener("click", () => copier(CONSIGNE_FEUILLE));
  $("#fp-creer-web").addEventListener("click", () => {
    const ap = $("#fp-apercu");
    let res;
    try { res = nettoyerFeuille($("#fp-json").value); } catch (err) { ap.hidden = true; return toast(err.message); }
    fp.brouillon = res.donnees;
    const n = res.lignesRetirees + res.sectionsRetirees;
    ap.hidden = false;
    ap.innerHTML = `<h4 class="fp-apercu-titre">Aperçu : vérifiez avant de publier</h4>
      ${n ? `<p class="message ok">${n} élément${n > 1 ? "s" : ""} interdit${n > 1 ? "s" : ""} retiré${n > 1 ? "s" : ""} automatiquement (codes, radio, numéros internes).</p>` : ""}
      <div class="fpw fpw-apercu">${htmlFeuilleWeb(res.donnees)}</div>
      <label class="fp-case"><input type="checkbox" id="fp-confirme-web"> <span>J'ai vérifié l'aperçu : il ne contient <b>aucun élément interdit</b>.</span></label>
      <div class="fc-ligne"><button type="button" class="btn-principal" id="fp-publier-web" disabled style="margin:0">Publier pour mon poste</button><button type="button" class="lien" id="fp-annuler-web">Annuler</button></div>`;
    $("#fp-confirme-web").addEventListener("change", (e) => { $("#fp-publier-web").disabled = !e.target.checked; });
    $("#fp-annuler-web").addEventListener("click", () => { ap.hidden = true; fp.brouillon = null; });
    $("#fp-publier-web").addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      const { error } = await sb.rpc("feuille_poste_donnees_publier", { p_donnees: fp.brouillon });
      if (error) { e.currentTarget.disabled = false; return toast(traduireErreur(error)); }
      ap.hidden = true; $("#fp-json").value = ""; fp.brouillon = null; fp.mode = "web";
      toast("Version web publiée pour votre poste"); chargerFeuille(); $("#vue-feuille").scrollTo({ top: 0, behavior: "smooth" });
    });
    ap.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  // Administrateur : toutes les feuilles, pour vérifier et retirer une feuille non conforme
  async function chargerFeuillesAdmin() {
    let bloc = $("#fp-admin");
    if (!bloc) { $("#vue-feuille").insertAdjacentHTML("beforeend", `<div class="panneau" id="fp-admin"></div>`); bloc = $("#fp-admin"); }
    const { data, error } = await sb.rpc("admin_feuilles_poste_v2");
    if (error) { bloc.innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    bloc.innerHTML = `<h3>Toutes les feuilles · administrateur</h3>` + ((data || []).length ? `<ul class="liste-partages">${data.map((f) => `
      <li><span><b>${esc(f.unite)}</b><small>${esc(f.corps || "")} · ${esc(quand(f.ajoute_le))} · ${esc(f.ajoute_par_nom)}</small></span>
        <span class="fc-ligne">${f.chemin ? `<button type="button" class="btn-secondaire petit" data-fpa-voir="${esc(f.chemin)}">Photo</button><button type="button" class="btn-danger petit" data-fpa-retirer="${esc(f.cle)}">Retirer la photo</button>` : ""}${f.donnees ? `<button type="button" class="btn-secondaire petit" data-fpa-web="${esc(f.cle)}">Version web</button><button type="button" class="btn-danger petit" data-fpa-retirer-web="${esc(f.cle)}">Retirer la version web</button>` : ""}</span></li>`).join("")}</ul><div id="fp-admin-web"></div>`
      : `<p class="aide">Aucun poste n'a encore partagé de feuille.</p>`);
    $$("[data-fpa-voir]", bloc).forEach((b) => b.addEventListener("click", async () => {
      const fen = window.open("", "_blank");
      try {
        const { data: signe, error: eS } = await sb.storage.from(SEAU_FEUILLES).createSignedUrl(b.dataset.fpaVoir, 600);
        if (eS || !signe) throw new Error("Fichier introuvable");
        if (fen) fen.location.href = signe.signedUrl; else window.open(signe.signedUrl, "_blank");
      } catch (err) { if (fen) fen.close(); toast(err.message); }
    }));
    $$("[data-fpa-web]", bloc).forEach((b) => b.addEventListener("click", () => {
      const f = data.find((x) => x.cle === b.dataset.fpaWeb);
      $("#fp-admin-web").innerHTML = `<div class="fpw fpw-apercu">${htmlFeuilleWeb(f.donnees)}</div>`;
      $("#fp-admin-web").scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    $$("[data-fpa-retirer-web]", bloc).forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error: e3 } = await sb.rpc("feuille_poste_donnees_retirer", { p_cle: b.dataset.fpaRetirerWeb });
      if (e3) return toast(traduireErreur(e3));
      toast("Version web retirée"); chargerFeuille();
    }));
    $$("[data-fpa-retirer]", bloc).forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { data: ancien, error: e2 } = await sb.rpc("feuille_poste_retirer", { p_cle: b.dataset.fpaRetirer });
      if (e2) return toast(traduireErreur(e2));
      if (ancien) await sb.storage.from(SEAU_FEUILLES).remove([ancien]);
      toast("Feuille retirée"); chargerFeuille();
    }));
  }

  /* ---------------- Communauté : Idées et sondages ---------------- */
  const STATUTS_IDEE = { proposee: "Proposée", planifiee: "Planifiée", realisee: "Réalisée ✅", refusee: "Non retenue" };
  let ongletIdees = "demandes";
  function initIdees() {
    $$("[data-idees]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.idees === ongletIdees)));
    $("#idees-demandes").hidden = ongletIdees !== "demandes";
    $("#idees-sondages").hidden = ongletIdees !== "sondages";
    $("#sondage-form").hidden = !estAdmin();
    if (estAdmin() && !$("#sondage-options").children.length) { ajouterOptionSondage(); ajouterOptionSondage(); }
    if (ongletIdees === "demandes") chargerIdees(); else chargerSondages();
  }
  $$("[data-idees]").forEach((b) => b.addEventListener("click", () => { ongletIdees = b.dataset.idees; initIdees(); }));
  async function chargerIdees() {
    const { data: brut, error } = await sb.rpc("idees_liste_v3");
    const data = (brut || []).filter((i) => corpsVisible(i.corps));
    if (error) { $("#idees-liste").innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    $("#idees-liste").innerHTML = (data || []).length ? data.map((i) => `
      <div class="idee">
        <button type="button" class="idee-vote ${i.j_ai_vote ? "vote" : ""}" data-voter="${i.id}" data-a="${i.j_ai_vote}" aria-pressed="${i.j_ai_vote}" aria-label="Voter pour cette idée">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m6 14 6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg><b>${i.nb_votes}</b></button>
        <div class="idee-txt"><b>${esc(i.titre)}</b>${i.description ? `<span>${esc(i.description)}</span>` : ""}
          <small class="qui">${pastille(i.auteur, i.auteur_nom)}<span>${esc(i.auteur_nom)} · ${esc(quand(i.cree_le))} · <span class="statut-idee ${esc(i.statut)}">${esc(STATUTS_IDEE[i.statut])}</span>${estAdmin() && !etat.corpsAdmin ? ` · ${esc(i.corps)}` : ""}</span></small>
          ${estAdmin() ? `<span class="fc-ligne"><select data-statut-idee="${i.id}" aria-label="Statut">${Object.entries(STATUTS_IDEE).map(([k, v]) => `<option value="${k}" ${k === i.statut ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></span>` : ""}
          ${i.est_moi || estAdmin() ? `<button class="lien rouge" data-suppr-idee="${i.id}">Supprimer</button>` : ""}
        </div>
      </div>`).join("") : `<p class="vide">Aucune demande pour le moment. Proposez la première !</p>`;
    hydraterPastilles($("#idees-liste"));
    $$("[data-voter]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      const r = b.dataset.a === "true"
        ? await sb.from("idees_votes").delete().eq("idee_id", b.dataset.voter).eq("user_id", etat.profil.id)
        : await sb.from("idees_votes").insert({ idee_id: b.dataset.voter });
      if (r.error) toast(traduireErreur(r.error));
      chargerIdees();
    }));
    $$("[data-statut-idee]").forEach((sel) => sel.addEventListener("change", async () => {
      const { error } = await sb.from("idees").update({ statut: sel.value }).eq("id", sel.dataset.statutIdee);
      if (error) return toast(traduireErreur(error));
      toast("Statut mis à jour"); chargerIdees();
    }));
    $$("[data-suppr-idee]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error } = await sb.from("idees").delete().eq("id", b.dataset.supprIdee);
      if (error) return toast(traduireErreur(error));
      chargerIdees();
    }));
  }
  $("#idee-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const titre = $("#idee-titre").value.trim();
    if (titre.length < 3) return toast("Décrivez votre idée en au moins 3 caractères");
    const { error } = await sb.from("idees").insert({ titre, description: $("#idee-desc").value.trim() || null, ...(estAdmin() && etat.corpsAdmin ? { corps: etat.corpsAdmin } : {}) });
    if (error) return toast(traduireErreur(error));
    $("#idee-titre").value = ""; $("#idee-desc").value = "";
    toast("Idée proposée : les autres membres peuvent voter"); chargerIdees();
  });
  async function chargerSondages() {
    const { data: brut, error } = await sb.rpc("sondages_liste_v2");
    const data = (brut || []).filter((x) => !x.corps || corpsVisible(x.corps));
    if (error) { $("#sondages-liste").innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    $("#sondages-liste").innerHTML = (data || []).length ? data.map((sd) => {
      const total = Number(sd.total) || 0, a_vote = sd.mon_choix !== null && sd.mon_choix !== undefined;
      return `<div class="panneau sondage"><b>${esc(sd.question)}</b><small class="ref">${total} vote${total > 1 ? "s" : ""}${sd.ferme ? " · terminé" : ""}${estAdmin() ? ` · ${esc(sd.corps || "tous les corps")}` : ""}</small>
        ${sd.options.map((o, i) => {
          const n = Number(sd.votes[i]) || 0, pc = total ? Math.round((n / total) * 100) : 0;
          return `<button type="button" class="sondage-option ${sd.mon_choix === i ? "choisie" : ""}" data-sondage="${sd.id}" data-choix="${i}" ${sd.ferme ? "disabled" : ""} style="--pc:${a_vote || sd.ferme ? pc : 0}%">
            <span>${esc(o)}</span>${a_vote || sd.ferme ? `<b>${pc} %</b>` : ""}</button>`;
        }).join("")}
        ${estAdmin() ? `<div class="fc-ligne"><button class="lien" data-fermer-sondage="${sd.id}" data-ferme="${sd.ferme}">${sd.ferme ? "Rouvrir" : "Terminer le sondage"}</button><button class="lien rouge" data-suppr-sondage="${sd.id}">Supprimer</button></div>` : ""}</div>`;
    }).join("") : `<p class="vide">Aucun sondage en cours.</p>`;
    $$("[data-sondage]").forEach((b) => b.addEventListener("click", async () => {
      await sb.from("sondages_votes").delete().eq("sondage_id", b.dataset.sondage).eq("user_id", etat.profil.id);
      const { error } = await sb.from("sondages_votes").insert({ sondage_id: b.dataset.sondage, choix: Number(b.dataset.choix) });
      if (error) toast(traduireErreur(error)); else toast("Vote enregistré");
      chargerSondages();
    }));
    $$("[data-fermer-sondage]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("sondages").update({ ferme: b.dataset.ferme !== "true" }).eq("id", b.dataset.fermerSondage);
      if (error) return toast(traduireErreur(error));
      chargerSondages();
    }));
    $$("[data-suppr-sondage]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error } = await sb.from("sondages").delete().eq("id", b.dataset.supprSondage);
      if (error) return toast(traduireErreur(error));
      chargerSondages();
    }));
  }
  function ajouterOptionSondage() {
    const n = $("#sondage-options").children.length;
    if (n >= 6) return toast("6 options au maximum");
    const i = document.createElement("input");
    i.maxLength = 80; i.placeholder = `Option ${n + 1}`; i.className = "sondage-opt";
    $("#sondage-options").appendChild(i);
  }
  $("#sondage-ajout-option").addEventListener("click", ajouterOptionSondage);
  $("#sondage-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const question = $("#sondage-question").value.trim();
    const options = $$(".sondage-opt").map((i) => i.value.trim()).filter(Boolean);
    if (question.length < 3) return toast("Écrivez la question");
    if (options.length < 2) return toast("Il faut au moins 2 options");
    const { error } = await sb.from("sondages").insert({ question, options, corps: etat.corpsAdmin || null });
    if (error) return toast(traduireErreur(error));
    $("#sondage-question").value = ""; $("#sondage-options").innerHTML = ""; ajouterOptionSondage(); ajouterOptionSondage();
    toast("Sondage publié"); chargerSondages();
  });

  /* ---------------- Communauté : Annonces de l'administrateur ----------------
     Types (info, important, urgent), début et fin programmés, pastille « Nouveau », page de toutes les annonces. */
  const TYPES_ANNONCE = { info: "Annonce", important: "❗ Important", urgent: "🚨 Urgent" };
  async function urlsAnnonces(chemins) {
    const c = [...new Set(chemins.filter(Boolean))];
    if (!c.length) return {};
    const { data } = await sb.storage.from("annonces").createSignedUrls(c, 3600);
    return Object.fromEntries((data || []).filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
  }
  const annonceExpiree = (a) => a.expire_le && new Date(a.expire_le) <= new Date();
  const annonceDebut = (a) => a.debut_le || a.cree_le;
  function annoncesLues() { try { return new Set(JSON.parse(localStorage.getItem("pm-annonces-lues") || "[]")); } catch { return new Set(); } }
  function marquerAnnonceLue(id) {
    const s = annoncesLues(); if (s.has(id)) return;
    s.add(id);
    try { localStorage.setItem("pm-annonces-lues", JSON.stringify([...s].slice(-200))); } catch { /* facultatif */ }
  }
  // Nouvelle = pas encore ouverte et publiée depuis moins de 21 jours
  const annonceNouvelle = (a, lues) => !lues.has(a.id) && Date.now() - new Date(annonceDebut(a)).getTime() < 21 * 864e5;
  function carteAnnonce(a, urls, lues, opts = {}) {
    const img = a.image_path && urls[a.image_path];
    const type = a.type || "info";
    const nouv = annonceNouvelle(a, lues);
    const fin = annonceExpiree(a);
    return `<article class="annonce an-${type}${a.epinglee && !opts.liste ? " annonce-fixe" : ""}${img ? " avec-image" : ""}${fin ? " an-terminee" : ""}" role="button" tabindex="0" data-annonce="${a.id}">
      ${img ? `<img src="${esc(img)}" alt="${esc(a.titre)}" decoding="async">` : ""}
      <div><small>${esc(TYPES_ANNONCE[type])} · ${esc(quand(annonceDebut(a)))}${nouv ? ` <em class="an-nouveau">Nouveau</em>` : ""}${fin ? ` <em class="an-fin">Terminée</em>` : ""}</small>
      <b>${esc(a.titre)}</b>${a.texte ? `<p>${esc(a.texte)}</p>` : ""}${a.texte && a.texte.length > 140 || a.lien ? `<span class="annonce-lien">${a.lien ? "Voir l'annonce et le lien ›" : "Lire la suite ›"}</span>` : ""}</div></article>`;
  }
  let annoncesCache = [];
  function brancherAnnonces(racine, parId, urls) {
    $$("[data-annonce]", racine).forEach((n) => {
      const ouvrir = () => ouvrirAnnonce(parId[n.dataset.annonce], urls);
      n.addEventListener("click", ouvrir);
      n.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ouvrir(); } });
    });
  }
  // Bannière en haut de l'accueil : seulement l'image de chaque annonce, en rotation; un toucher ouvre l'annonce complète
  const car = { minuteur: null, i: 0, n: 0 };
  function allerDiapo(i, doux = true) {
    const piste = $("#car-piste");
    if (!piste || !car.n) return;
    car.i = (i + car.n) % car.n;
    piste.scrollTo({ left: car.i * piste.clientWidth, behavior: doux ? "smooth" : "auto" });
    $$("#car-points button").forEach((b, k) => b.setAttribute("aria-selected", String(k === car.i)));
  }
  function demarrerRotation() {
    clearInterval(car.minuteur);
    if (car.n < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    car.minuteur = setInterval(() => { if (document.visibilityState === "visible" && etat.vue === "accueil") allerDiapo(car.i + 1); }, 5000);
  }
  function diapo(a, urls, lues) {
    const img = a.image_path && urls[a.image_path];
    const type = a.type || "info";
    const nouv = annonceNouvelle(a, lues);
    const marque = type !== "info" || nouv ? `<span class="car-marque an-${type}">${type !== "info" ? esc(TYPES_ANNONCE[type]) : "Nouveau"}</span>` : "";
    return img
      ? `<button type="button" class="car-diapo" data-annonce="${a.id}" aria-label="${esc(a.titre)} : voir l'annonce" style="--fond:url('${esc(img)}')"><img src="${esc(img)}" alt="" decoding="async">${marque}</button>`
      : `<button type="button" class="car-diapo sans-image an-${type}" data-annonce="${a.id}" aria-label="${esc(a.titre)} : voir l'annonce"><span class="car-titre">${esc(a.titre)}</span>${marque}</button>`;
  }
  async function afficherAnnonces() {
    const { data } = await sb.from("annonces").select("*").eq("actif", true).order("cree_le", { ascending: false }).limit(40);
    const maintenant = new Date();
    annoncesCache = (data || []).filter((a) => (!a.corps || corpsVisible(a.corps)) && (!a.debut_le || new Date(a.debut_le) <= maintenant))
      .sort((x, y) => new Date(annonceDebut(y)) - new Date(annonceDebut(x)));
    const ordre = { urgent: 0, important: 1, info: 2 };
    const courantes = annoncesCache.filter((a) => !annonceExpiree(a))
      .sort((x, y) => (y.epinglee - x.epinglee) || (ordre[x.type || "info"] - ordre[y.type || "info"]) || (new Date(annonceDebut(y)) - new Date(annonceDebut(x))))
      .slice(0, 8);
    // Les anciennes zones de cartes ne servent plus : tout passe par la bannière
    $("#ac-fixes").hidden = true; $("#ac-fixes").innerHTML = "";
    $("#ac-annonces").hidden = true; $("#ac-annonces").innerHTML = "";
    const urls = await urlsAnnonces(courantes.map((a) => a.image_path));
    const lues = annoncesLues();
    const bloc = $("#ac-carrousel");
    car.n = courantes.length; car.i = 0;
    bloc.hidden = !car.n;
    $("#car-piste").innerHTML = courantes.map((a) => diapo(a, urls, lues)).join("");
    $("#car-points").innerHTML = car.n > 1 ? courantes.map((a, k) => `<button type="button" role="tab" aria-selected="${k === 0}" aria-label="Annonce ${k + 1} sur ${car.n}"></button>`).join("") : "";
    $$("#car-points button").forEach((b, k) => b.addEventListener("click", () => { allerDiapo(k); demarrerRotation(); }));
    const piste = $("#car-piste");
    piste.onscroll = () => { const k = Math.round(piste.scrollLeft / Math.max(1, piste.clientWidth)); if (k !== car.i) { car.i = k; $$("#car-points button").forEach((b, x) => b.setAttribute("aria-selected", String(x === k))); } };
    // Le membre fait glisser ou touche : la rotation repart de zéro
    piste.onpointerdown = () => demarrerRotation();
    bloc.onmouseenter = () => clearInterval(car.minuteur);
    bloc.onmouseleave = () => demarrerRotation();
    demarrerRotation();
    const tout = $("#ac-annonces-tout");
    tout.hidden = !annoncesCache.length;
    const nbNouv = annoncesCache.filter((a) => annonceNouvelle(a, lues)).length;
    tout.textContent = `Tout voir (${annoncesCache.length})${nbNouv ? ` · ${nbNouv} nouv.` : ""} ›`;
    const parId = Object.fromEntries(annoncesCache.map((a) => [a.id, a]));
    $$("[data-annonce]", piste).forEach((n) => n.addEventListener("click", () => ouvrirAnnonce(parId[n.dataset.annonce], urls)));
  }
  // Page Entreprises : les annonces de la catégorie « entreprise »
  let filtreEnt = "toutes";
  $$("[data-ent-filtre]").forEach((b) => b.addEventListener("click", () => {
    filtreEnt = b.dataset.entFiltre;
    $$("[data-ent-filtre]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    rendreEntreprises();
  }));
  // Entreprises (table séparée des annonces). L'administrateur les ajoute et les modifie ici même.
  let entEdition = null;
  async function rendreEntreprises() {
    const z = $("#ent-liste");
    const admin = estAdmin();
    const { data, error } = await sb.from("entreprises").select("*").order("cree_le", { ascending: false }).limit(200);
    if (error) { z.innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    // Une entreprise a toujours sa propre copie d'image (dossier entreprises/), jamais celle d'une annonce
    if (admin) {
      for (const e of data || []) {
        if (!e.image_path || e.image_path.startsWith("entreprises/")) continue;
        const copie = `entreprises/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${e.image_path.split(".").pop()}`;
        const { error: ec } = await sb.storage.from("annonces").copy(e.image_path, copie);
        if (ec) continue;
        const { error: eu } = await sb.from("entreprises").update({ image_path: copie }).eq("id", e.id);
        if (!eu) e.image_path = copie;
      }
    }
    const toutes = (data || []).filter((e) => admin || e.actif);
    const liste = filtreEnt === "policier" ? toutes.filter((e) => e.geree_par_policier) : filtreEnt === "rabais" ? toutes.filter((e) => e.rabais_police) : toutes;
    if (!liste.length) {
      z.innerHTML = `<p class="vide">${filtreEnt === "policier" ? "Aucune entreprise gérée par un policier pour le moment." : filtreEnt === "rabais" ? "Aucun rabais police pour le moment." : admin ? "Aucune entreprise. Touchez « Ajouter une entreprise »." : "Aucune entreprise pour le moment. Revenez bientôt !"}</p>`;
      return;
    }
    const urls = await urlsAnnonces(liste.map((e) => e.image_path));
    const lues = annoncesLues();
    z.innerHTML = liste.map((e) => {
      const img = e.image_path && urls[e.image_path];
      let site = ""; try { site = e.lien ? new URL(e.lien).hostname.replace(/^www\./, "") : ""; } catch { /* lien invalide */ }
      const nouv = !lues.has(e.id) && Date.now() - new Date(e.cree_le).getTime() < 21 * 864e5;
      return `<article class="ent-carte${e.actif ? "" : " ent-masquee"}">
        <div role="button" tabindex="0" data-entreprise="${e.id}" class="ent-ouvrir">
        ${img ? `<div class="ent-image" style="--fond:url('${esc(img)}')"><img src="${esc(img)}" alt="" loading="lazy" decoding="async"></div>` : `<div class="ent-image sans-image"><span>${esc(e.nom.slice(0, 1).toUpperCase())}</span></div>`}
        <div class="ent-corps">
          <div class="ent-marques">${e.rabais_police ? `<span class="ent-rabais">🏷️ Rabais police</span>` : ""}${e.geree_par_policier ? `<span class="ent-policier">👮 Gérée par un policier</span>` : ""}${nouv ? `<span class="an-nouveau">Nouveau</span>` : ""}${e.actif ? "" : `<span class="an-fin">Masquée</span>`}</div>
          <b>${esc(e.nom)}</b>
          ${e.histoire ? `<p>${esc(e.histoire)}</p>` : ""}
          <span class="ent-actions"><span class="annonce-lien">Lire leur histoire ›</span>${site ? `<small>${esc(site)}</small>` : ""}</span>
        </div></div>
        ${admin ? `<div class="fc-ligne ent-adm"><button class="btn-secondaire petit" data-ent-modifier="${e.id}">Modifier</button><button class="btn-secondaire petit" data-ent-basculer="${e.id}" data-actif="${e.actif}">${e.actif ? "Masquer" : "Afficher"}</button><button class="btn-danger petit" data-ent-suppr="${e.id}">Supprimer</button></div>` : ""}
      </article>`;
    }).join("");
    const parId = Object.fromEntries(liste.map((e) => [e.id, e]));
    $$("[data-entreprise]", z).forEach((n) => {
      const ouvrir = () => {
        const e = parId[n.dataset.entreprise];
        ouvrirAnnonce({ id: e.id, entreprise: true, geree_par_policier: e.geree_par_policier, rabais_police: e.rabais_police, titre: e.nom, texte: e.histoire, lien: e.lien, image_path: e.image_path, cree_le: e.cree_le, modifie_le: e.modifie_le }, urls);
        const m = n.querySelector(".an-nouveau"); if (m) m.remove();
      };
      n.addEventListener("click", ouvrir);
      n.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ouvrir(); } });
    });
    $$("[data-ent-modifier]", z).forEach((b) => b.addEventListener("click", () => ouvrirFormEnt(parId[b.dataset.entModifier])));
    $$("[data-ent-basculer]", z).forEach((b) => b.addEventListener("click", async () => {
      const { error: e } = await sb.from("entreprises").update({ actif: b.dataset.actif !== "true" }).eq("id", b.dataset.entBasculer);
      if (e) return toast(traduireErreur(e));
      rendreEntreprises();
    }));
    $$("[data-ent-suppr]", z).forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const e = parId[b.dataset.entSuppr];
      const { error: er } = await sb.from("entreprises").delete().eq("id", e.id);
      if (er) return toast(traduireErreur(er));
      if (e.image_path) {
        const { count } = await sb.from("annonces").select("id", { count: "exact", head: true }).eq("image_path", e.image_path);
        if (!count) await sb.storage.from("annonces").remove([e.image_path]); // l'image peut aussi servir à une annonce
      }
      toast("Entreprise supprimée"); rendreEntreprises();
    }));
  }
  function ouvrirFormEnt(e) {
    entEdition = e || null;
    $("#ent-form").hidden = false; $("#ent-ajouter").hidden = true;
    $("#ent-form-titre").textContent = e ? `Modifier « ${e.nom} »` : "Nouvelle entreprise";
    $("#ent-nom").value = e ? e.nom : ""; $("#ent-histoire").value = e ? e.histoire || "" : ""; $("#ent-rabais").value = e ? e.rabais_police || "" : ""; $("#ent-lien").value = e ? e.lien || "" : "";
    $("#ent-policier").checked = !!(e && e.geree_par_policier);
    $("#ent-image").value = ""; $("#ent-fichier").textContent = "";
    $("#ent-image-btn").textContent = e && e.image_path ? "Remplacer l'image" : "Ajouter une image (1600 × 900 idéalement)";
    $("#ent-envoyer").textContent = e ? "Enregistrer les modifications" : "Publier l'entreprise";
    $("#ent-form").scrollIntoView({ behavior: "smooth", block: "start" });
    $("#ent-nom").focus();
  }
  function fermerFormEnt() { entEdition = null; $("#ent-form").hidden = true; $("#ent-ajouter").hidden = false; }
  $("#ent-ajouter").addEventListener("click", () => ouvrirFormEnt(null));
  $("#ent-annuler").addEventListener("click", fermerFormEnt);
  $("#ent-image").addEventListener("change", (e) => { const f = e.target.files[0]; $("#ent-fichier").textContent = f ? `Image : ${f.name}` : ""; });
  $("#ent-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const nom = $("#ent-nom").value.trim();
    if (!nom) return $("#ent-nom").focus();
    const lien = $("#ent-lien").value.trim();
    if (lien && !/^https:\/\/\S+$/.test(lien)) return toast("Le site web doit commencer par https://");
    const btn = $("#ent-envoyer"); btn.disabled = true;
    let image_path = entEdition ? entEdition.image_path : null;
    const f = $("#ent-image").files[0];
    if (f) {
      if (f.size > 5 * 1024 * 1024) { btn.disabled = false; return toast("Image trop lourde (5 Mo maximum)"); }
      image_path = `entreprises/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${(f.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`;
      const { error } = await sb.storage.from("annonces").upload(image_path, f, { contentType: f.type });
      if (error) { btn.disabled = false; return toast(traduireErreur(error)); }
    }
    const champs = { nom, histoire: $("#ent-histoire").value.trim() || null, rabais_police: $("#ent-rabais").value.trim() || null, lien: lien || null, image_path, geree_par_policier: $("#ent-policier").checked };
    const ancienne = entEdition && entEdition.image_path;
    const { error } = entEdition
      ? await sb.from("entreprises").update({ ...champs, modifie_le: new Date().toISOString() }).eq("id", entEdition.id)
      : await sb.from("entreprises").insert(champs);
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    if (f && ancienne && ancienne !== image_path) await sb.storage.from("annonces").remove([ancienne]);
    toast(entEdition ? "Entreprise modifiée" : "Entreprise publiée");
    fermerFormEnt(); rendreEntreprises();
  });

  async function ouvrirToutesAnnonces() {
    const urls = await urlsAnnonces(annoncesCache.map((a) => a.image_path));
    const lues = annoncesLues();
    const z = $("#annonces-t-liste");
    z.innerHTML = annoncesCache.length ? annoncesCache.map((a) => carteAnnonce(a, urls, lues, { liste: true })).join("") : `<p class="vide">Aucune annonce pour le moment.</p>`;
    brancherAnnonces(z, Object.fromEntries(annoncesCache.map((a) => [a.id, a])), urls);
    $("#annonces-voile").hidden = false;
  }
  $("#ac-annonces-tout").addEventListener("click", ouvrirToutesAnnonces);
  $("#annonces-t-fermer").addEventListener("click", () => ($("#annonces-voile").hidden = true));
  $("#annonces-voile").addEventListener("click", (e) => { if (e.target.id === "annonces-voile") $("#annonces-voile").hidden = true; });
  async function ouvrirAnnonceParId(id) {
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return;
    const { data: a } = await sb.from("annonces").select("*").eq("id", id).maybeSingle();
    if (!a) return toast("Cette annonce n'est plus disponible");
    ouvrirAnnonce(a, await urlsAnnonces([a.image_path]));
  }
  $("#annonce-d-lien").addEventListener("click", (e) => {
    const v = e.currentTarget.dataset.vue; if (!v) return;
    e.preventDefault(); $("#annonce-voile").hidden = true; afficherVue(v);
  });
  function ouvrirAnnonce(a, urls) {
    if (!a) return;
    marquerAnnonceLue(a.id);
    const img = $("#annonce-d-img"), u = a.image_path && urls[a.image_path];
    img.hidden = !u; if (u) { img.src = u; img.alt = a.titre; }
    const type = a.type || "info";
    $("#annonce-d-type").hidden = type === "info" || !!a.entreprise;
    $("#annonce-d-type").className = `an-pastille an-${type}`;
    $("#annonce-d-type").textContent = TYPES_ANNONCE[type];
    $("#annonce-d-date").textContent = `${a.entreprise ? (a.geree_par_policier ? "Entreprise · gérée par un policier" : "Entreprise") : "Annonce"} · ${quand(annonceDebut(a))}${a.expire_le ? (annonceExpiree(a) ? " · terminée" : ` · jusqu'au ${dateFr(a.expire_le)}`) : ""}${a.modifie_le ? " · modifiée" : ""}`;
    $("#annonce-d-titre").textContent = a.titre;
    $("#annonce-d-texte").textContent = a.texte || ""; $("#annonce-d-texte").hidden = !a.texte;
    $("#annonce-d-rabais").hidden = !a.rabais_police;
    $("#annonce-d-rabais-txt").textContent = a.rabais_police || "";
    const l = $("#annonce-d-lien");
    const lienOk = a.lien && /^https:\/\//.test(a.lien);
    l.hidden = !lienOk;
    // Lien vers une page de l'app (ex. https://policemanagement.ca/#aide) : ouverte dans l'app, sans quitter
    const interne = lienOk && (a.lien.match(/^https:\/\/(?:www\.)?policemanagement\.ca\/?#([a-z]+)$/) || [])[1];
    l.dataset.vue = interne || "";
    if (lienOk) { l.href = a.lien; l.textContent = interne === "aide" ? "Voir le guide d'installation, en images ›" : interne ? "Ouvrir dans l'app ›" : "Visiter le site web ↗"; }
    const site = $("#annonce-d-site");
    site.hidden = !lienOk || !!interne;
    if (lienOk) { try { site.textContent = new URL(a.lien).hostname.replace(/^www\./, ""); } catch { site.hidden = true; } }
    $("#annonce-voile").hidden = false;
    // La pastille « Nouveau » disparaît une fois l'annonce ouverte
    $$(`[data-annonce="${a.id}"] .an-nouveau`).forEach((x) => x.remove());
    const tout = $("#ac-annonces-tout");
    if (tout && !tout.hidden) { const lues = annoncesLues(); const n = annoncesCache.filter((x) => annonceNouvelle(x, lues)).length; tout.textContent = `Tout voir (${annoncesCache.length})${n ? ` · ${n} nouv.` : ""} ›`; }
  }
  $("#annonce-d-fermer").addEventListener("click", () => ($("#annonce-voile").hidden = true));
  $("#annonce-voile").addEventListener("click", (e) => { if (e.target.id === "annonce-voile") $("#annonce-voile").hidden = true; });

  /* --- Administration des annonces : publier, programmer, modifier, aperçu --- */
  let annonceEdition = null; // annonce en cours de modification
  let annoncesAdmin = [];
  let typeAnnonce = "info";

  const versLocal = (iso) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
  const depuisLocal = (v) => (v ? new Date(v).toISOString() : null);
  function choisirTypeAnnonce(t) {
    typeAnnonce = t;
    $$("[data-an-type]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.anType === t)));
    apercuAnnonce();
  }
  $$("[data-an-type]").forEach((b) => b.addEventListener("click", () => choisirTypeAnnonce(b.dataset.anType)));
  let apercuImage = null;
  function apercuAnnonce() {
    const a = { id: "apercu", titre: $("#adm-annonce-titre").value.trim() || "Titre de l'annonce", texte: $("#adm-annonce-texte").value.trim() || null, lien: $("#adm-annonce-lien").value.trim() || null,
      type: typeAnnonce, epinglee: $("#adm-annonce-fixe").checked, debut_le: depuisLocal($("#adm-annonce-debut").value), cree_le: new Date().toISOString(), image_path: apercuImage ? "apercu" : null };
    $("#adm-annonce-apercu").innerHTML = carteAnnonce(a, apercuImage ? { apercu: apercuImage } : {}, new Set());
  }
  ["#adm-annonce-titre", "#adm-annonce-texte", "#adm-annonce-lien", "#adm-annonce-debut", "#adm-annonce-fixe"].forEach((s) => $(s).addEventListener("input", apercuAnnonce));
  $("#adm-annonce-fixe").addEventListener("change", apercuAnnonce);
  $("#adm-annonce-image").addEventListener("change", (e) => {
    const f = e.target.files[0];
    $("#adm-annonce-fichier").textContent = f ? `Image : ${f.name}` : "";
    if (apercuImage) URL.revokeObjectURL(apercuImage);
    apercuImage = f ? URL.createObjectURL(f) : null;
    apercuAnnonce();
  });
  function viderFormAnnonce() {
    annonceEdition = null;
    ["#adm-annonce-titre", "#adm-annonce-texte", "#adm-annonce-lien", "#adm-annonce-debut", "#adm-annonce-fin", "#adm-annonce-image"].forEach((s) => ($(s).value = ""));
    $("#adm-annonce-fixe").checked = false; $("#adm-annonce-notifier").checked = true;
    $("#adm-annonce-fichier").textContent = "";
    if (apercuImage) URL.revokeObjectURL(apercuImage);
    apercuImage = null;
    $("#adm-annonce-envoyer").textContent = "Publier l'annonce";
    $("#adm-annonce-annuler").hidden = true;
    $("#adm-annonce-notifier-l").hidden = false;
    $("#adm-annonce-image-btn").textContent = "Ajouter une image (facultatif)";
    $("#adm-annonce-mode").textContent = "Les annonces s'affichent en haut de l'accueil des membres visés.";
    choisirTypeAnnonce("info");
  }
  async function modifierAnnonce(a) {
    annonceEdition = a;
    $("#adm-annonce-titre").value = a.titre || "";
    $("#adm-annonce-texte").value = a.texte || "";
    $("#adm-annonce-lien").value = a.lien || "";
    $("#adm-annonce-debut").value = versLocal(a.debut_le);
    $("#adm-annonce-fin").value = versLocal(a.expire_le);
    $("#adm-annonce-fixe").checked = !!a.epinglee;
    $("#adm-annonce-corps").value = a.corps || "";
    $("#adm-annonce-notifier-l").hidden = !!a.notifie_le; // une annonce déjà annoncée ne renvoie pas de notification
    $("#adm-annonce-notifier").checked = !a.notifie_le && a.notifier;
    $("#adm-annonce-image-btn").textContent = a.image_path ? "Remplacer l'image" : "Ajouter une image (facultatif)";
    if (a.image_path) { const u = await urlsAnnonces([a.image_path]); apercuImage = u[a.image_path] || null; }
    $("#adm-annonce-envoyer").textContent = "Enregistrer les modifications";
    $("#adm-annonce-annuler").hidden = false;
    $("#adm-annonce-mode").textContent = `Modification de « ${a.titre} ». Les membres verront la mention « modifiée ».`;
    choisirTypeAnnonce(a.type || "info");
    $("#adm-annonce-form").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  $("#adm-annonce-annuler").addEventListener("click", viderFormAnnonce);
  $("#adm-annonce-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const titre = $("#adm-annonce-titre").value.trim();
    if (!titre) return $("#adm-annonce-titre").focus();
    const lien = $("#adm-annonce-lien").value.trim();
    if (lien && !/^https:\/\/\S+$/.test(lien)) return toast("Le lien doit commencer par https://");
    const debut = depuisLocal($("#adm-annonce-debut").value), fin = depuisLocal($("#adm-annonce-fin").value);
    if (debut && fin && new Date(fin) <= new Date(debut)) return toast("La fin doit être après le début.");
    if (fin && new Date(fin) <= new Date()) return toast("La date de fin est déjà passée.");
    const btn = $("#adm-annonce-envoyer"); btn.disabled = true;
    let image_path = annonceEdition ? annonceEdition.image_path : null;
    const f = $("#adm-annonce-image").files[0];
    if (f) {
      if (f.size > 5 * 1024 * 1024) { btn.disabled = false; return toast("Image trop lourde (5 Mo maximum)"); }
      image_path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${(f.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`;
      const { error } = await sb.storage.from("annonces").upload(image_path, f, { contentType: f.type });
      if (error) { btn.disabled = false; return toast(traduireErreur(error)); }
    }
    const champs = { titre, lien: lien || null, texte: $("#adm-annonce-texte").value.trim() || null, image_path, corps: $("#adm-annonce-corps").value || null,
      epinglee: $("#adm-annonce-fixe").checked, type: typeAnnonce, debut_le: debut, expire_le: fin };
    let error;
    if (annonceEdition) {
      const ancienneImage = annonceEdition.image_path;
      ({ error } = await sb.from("annonces").update({ ...champs, modifie_le: new Date().toISOString(), ...(annonceEdition.notifie_le ? {} : { notifier: $("#adm-annonce-notifier").checked }) }).eq("id", annonceEdition.id));
      if (!error && f && ancienneImage && ancienneImage !== image_path) await sb.storage.from("annonces").remove([ancienneImage]);
    } else {
      ({ error } = await sb.from("annonces").insert({ ...champs, notifier: $("#adm-annonce-notifier").checked }));
    }
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    const programmee = debut && new Date(debut) > new Date();
    toast(annonceEdition ? "Annonce modifiée" : programmee ? `Annonce programmée pour le ${dateFr(debut)}` : $("#adm-annonce-notifier").checked ? "Annonce publiée : les membres sont avisés" : "Annonce publiée sans notification");
    viderFormAnnonce(); rendreAnnoncesAdmin(); afficherAnnonces();
  });
  function etatAnnonce(a) {
    if (!a.actif) return "masquée";
    if (a.debut_le && new Date(a.debut_le) > new Date()) return `programmée pour le ${dateFr(a.debut_le)}`;
    if (annonceExpiree(a)) return "terminée";
    return a.expire_le ? `en ligne jusqu'au ${dateFr(a.expire_le)}` : "en ligne";
  }
  async function rendreAnnoncesAdmin() {
    if (!$("#adm-annonce-apercu").innerHTML) apercuAnnonce();
    const { data: brut } = await sb.from("annonces").select("*").order("cree_le", { ascending: false }).limit(60);
    annoncesAdmin = (brut || []).filter((a) => !a.corps || corpsVisible(a.corps));
    $("#adm-annonces").innerHTML = annoncesAdmin.length ? annoncesAdmin.map((a) => `<li class="an-adm an-${a.type || "info"}"><span><b>${esc(TYPES_ANNONCE[a.type || "info"])} · ${esc(a.titre)}</b><small>${esc(a.corps || "Tous les corps")} · publiée le ${esc(dateFr(a.cree_le))} · <b>${esc(etatAnnonce(a))}</b>${a.image_path ? " · avec image" : ""}${a.epinglee ? " · bannière fixe" : ""}${a.lien ? " · avec lien" : ""}${a.notifie_le ? " · membres avisés" : a.notifier ? " · notification prévue" : " · sans notification"}</small></span>
      <span class="fc-ligne"><button class="btn-secondaire petit" data-modifier-annonce="${a.id}">Modifier</button><button class="btn-secondaire petit" data-epingler-annonce="${a.id}" data-fixe="${a.epinglee}">${a.epinglee ? "Retirer de la bannière" : "Bannière fixe"}</button><button class="btn-secondaire petit" data-basculer-annonce="${a.id}" data-actif="${a.actif}">${a.actif ? "Masquer" : "Afficher"}</button>
      <button class="btn-danger petit" data-suppr-annonce="${a.id}" data-image="${esc(a.image_path || "")}">Supprimer</button></span></li>`).join("") : `<li class="vide-petit">Aucune annonce publiée.</li>`;
    const parId = Object.fromEntries(annoncesAdmin.map((a) => [a.id, a]));
    $$("[data-modifier-annonce]").forEach((b) => b.addEventListener("click", () => modifierAnnonce(parId[b.dataset.modifierAnnonce])));
    $$("[data-epingler-annonce]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("annonces").update({ epinglee: b.dataset.fixe !== "true" }).eq("id", b.dataset.epinglerAnnonce);
      if (error) return toast(traduireErreur(error));
      toast(b.dataset.fixe !== "true" ? "Annonce en bannière fixe" : "Bannière retirée"); rendreAnnoncesAdmin(); afficherAnnonces();
    }));
    $$("[data-basculer-annonce]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("annonces").update({ actif: b.dataset.actif !== "true" }).eq("id", b.dataset.basculerAnnonce);
      if (error) return toast(traduireErreur(error));
      rendreAnnoncesAdmin(); afficherAnnonces();
    }));
    $$("[data-suppr-annonce]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      if (b.dataset.image) await sb.storage.from("annonces").remove([b.dataset.image]);
      const { error } = await sb.from("annonces").delete().eq("id", b.dataset.supprAnnonce);
      if (error) return toast(traduireErreur(error));
      if (annonceEdition && annonceEdition.id === b.dataset.supprAnnonce) viderFormAnnonce();
      toast("Annonce supprimée"); rendreAnnoncesAdmin(); afficherAnnonces();
    }));
  }
  /* ---------------- Signaler un problème : description + contexte technique minimal, lu par l'administrateur ---------------- */
  const versionSite = () => { const sc = document.querySelector('script[src*="app.js"]'); const m = sc && sc.getAttribute("src").match(/v=(\d+)/); return m ? m[1] : ""; };
  const appareilCourt = () => {
    const ua = navigator.userAgent;
    const os = /iPhone|iPad|iPod/.test(ua) ? "iOS " + ((ua.match(/OS (\d+)[._](\d+)/) || []).slice(1, 3).join(".") || "") : /Android/.test(ua) ? "Android " + ((ua.match(/Android ([\d.]+)/) || [])[1] || "") : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "Autre";
    const nav = /PoliceManagementAndroid/.test(ua) ? "app Android" : /PoliceManagement/.test(ua) && !/Safari\//.test(ua) ? "app iPhone/iPad" : /CriOS|Chrome\//.test(ua) && !/Edg\//.test(ua) ? "Chrome" : /Edg\//.test(ua) ? "Edge" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "navigateur";
    const installe = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches ? ", installée" : "";
    return `${os.trim()} · ${nav}${installe}`.slice(0, 200);
  };
  function ouvrirProbleme() {
    const vue = etat.vueAvant || "accueil";
    $("#pb-infos").textContent = `Envoyé avec : section « ${vue} », version ${versionSite() || "?"}, ${appareilCourt()}, écran ${screen.width}×${screen.height}. Rien d'autre.`;
    $("#pb-texte").value = "";
    $("#pb-voile").hidden = false;
    setTimeout(() => $("#pb-texte").focus(), 100);
  }
  $("#pb-fermer").addEventListener("click", () => ($("#pb-voile").hidden = true));
  $("#pb-voile").addEventListener("click", (e) => { if (e.target.id === "pb-voile") $("#pb-voile").hidden = true; });
  $("#pb-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const texte = $("#pb-texte").value.trim();
    if (texte.length < 5) return toast("Décrivez le problème en quelques mots");
    const btn = $("#pb-form button[type=submit]"); btn.disabled = true;
    const { error } = await sb.from("problemes_app").insert({ description: texte.slice(0, 1500), vue: (etat.vueAvant || "accueil").slice(0, 40), version: versionSite().slice(0, 40), appareil: appareilCourt(), ecran: `${screen.width}x${screen.height}` });
    btn.disabled = false;
    if (error) return toast(traduireErreur(error));
    $("#pb-voile").hidden = true;
    toast("Merci ! L'administrateur a reçu votre signalement.");
  });
  $$('[data-action="probleme"]').forEach((b) => b.addEventListener("click", ouvrirProbleme));
  async function rendreProblemes() {
    const { data } = await sb.from("problemes_app").select("id, description, vue, version, appareil, ecran, cree_le, user_id").eq("traite", false).order("cree_le", { ascending: false }).limit(50);
    const n = (data || []).length;
    $("#adm-pb-nb").textContent = n || ""; $("#adm-pb-nb").hidden = !n;
    const nom = (id) => { const c = (comptesAdmin || []).find((x) => x.id === id); return c ? [c.grade, c.nom_complet].filter(Boolean).join(" ") : "Membre"; };
    $("#adm-problemes").innerHTML = n ? data.map((x) => `<li><span><b>${esc(x.description)}</b><small>${esc(nom(x.user_id))} · ${esc(x.vue || "?")} · ${esc(x.appareil || "")} · écran ${esc(x.ecran || "?")} · version ${esc(x.version || "?")} · ${esc(dateFr(x.cree_le))}</small></span>
      <span class="fc-ligne"><button class="btn-secondaire petit" data-pb-regle="${x.id}">Réglé</button></span></li>`).join("") : `<li class="vide-petit">Aucun problème signalé.</li>`;
    $$("[data-pb-regle]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("problemes_app").update({ traite: true }).eq("id", b.dataset.pbRegle);
      if (error) return toast(traduireErreur(error));
      rendreProblemes();
    }));
  }

  async function rendreSignalements() {
    const { data } = await sb.from("signalements").select("*").eq("traite", false).order("cree_le", { ascending: false });
    const n = (data || []).length;
    $("#adm-sig-nb").textContent = n || ""; $("#adm-sig-nb").hidden = !n;
    $("#adm-signalements").innerHTML = n ? data.map((x) => `<li><span><b>${x.type === "feuille" ? "Feuille de poste signalée" : x.type === "sujet" ? "Sujet signalé" : "Réponse signalée"}</b><small>« ${esc(x.extrait || "")} » · ${esc(dateFr(x.cree_le))}</small></span>
      <span class="fc-ligne">${x.type === "feuille" ? `<span class="aide">${esc(x.raison || "")} Vérifiez-la dans Feuilles de poste.</span>` : `<button class="btn-danger petit" data-retirer-pub="${x.id}" data-type="${x.type}" data-cible="${x.cible}">Retirer la publication</button>`}
      <button class="btn-secondaire petit" data-traiter="${x.id}">Rien à faire</button></span></li>`).join("") : `<li class="vide-petit">Aucun signalement à traiter.</li>`;
    const traiter = (id) => sb.from("signalements").update({ traite: true }).eq("id", id);
    $$("[data-traiter]").forEach((b) => b.addEventListener("click", async () => { await traiter(b.dataset.traiter); rendreSignalements(); }));
    $$("[data-retirer-pub]").forEach((b) => b.addEventListener("click", async () => {
      if (!b.dataset.arme) { b.dataset.arme = "1"; b.textContent = "Confirmer"; return; }
      const { error } = await sb.from(b.dataset.type === "sujet" ? "forum_sujets" : "forum_reponses").delete().eq("id", b.dataset.cible);
      if (error) return toast(traduireErreur(error));
      await traiter(b.dataset.retirerPub); toast("Publication retirée"); rendreSignalements();
    }));
  }


  /* ---------------- Administration : corps de police affiché, sous-onglets, messagerie par corps ---------------- */
  const corpsDe = (p) => ((p && (p.corps_police || p.corps)) || "").trim() || "Sans corps";
  etat.corpsAdmin = (() => { try { return localStorage.getItem("pm-corps-admin") || ""; } catch { return ""; } })();
  const corpsVisible = (c) => !estAdmin() || !etat.corpsAdmin || (c || "Sans corps") === etat.corpsAdmin;
  const estSQ = () => /s[ûu]ret[ée] du qu[ée]bec/i.test((etat.profil && etat.profil.corps_police) || "");
  function corpsConnus() {
    const noms = new Set(["Sûreté du Québec"]);
    (etat.corps || []).forEach((c) => noms.add(c.nom));
    Object.keys(ORGANISATIONS).forEach((n) => noms.add(n));
    (comptesAdmin || []).forEach((p) => noms.add(corpsDe(p)));
    ((msg && msg.comptes) || []).forEach((p) => noms.add(corpsDe(p)));
    return [...noms].filter(Boolean).sort((a, b) => a.localeCompare(b, "fr"));
  }
  function remplirCorpsAdmin() {
    if (!estAdmin()) return;
    const sel = $("#corps-admin");
    const avecComptes = new Set((comptesAdmin || []).map(corpsDe));
    const noms = corpsConnus();
    const opt = (n) => `<option value="${esc(n)}">${esc(n)}</option>`;
    sel.innerHTML = `<option value="">Tous les corps</option>` +
      `<optgroup label="Avec des membres">${noms.filter((n) => avecComptes.has(n)).map(opt).join("")}</optgroup>` +
      `<optgroup label="Autres corps">${noms.filter((n) => !avecComptes.has(n)).map(opt).join("")}</optgroup>`;
    sel.value = etat.corpsAdmin;
    if (sel.value !== etat.corpsAdmin) { etat.corpsAdmin = ""; sel.value = ""; }
    sel.hidden = false;
    document.body.classList.add("est-admin");
    $("#adm-corps-titre").textContent = etat.corpsAdmin || "Tous les corps de police";
    const cible = (id, defaut) => { const s2 = $(id); const v = s2.value; s2.innerHTML = `<option value="">Tous les corps</option>` + noms.map(opt).join(""); s2.value = v || defaut; };
    cible("#adm-annonce-corps", etat.corpsAdmin);
    cible("#adm-modele-corps", etat.corpsAdmin);
  }
  $("#corps-admin").addEventListener("change", (e) => {
    etat.corpsAdmin = e.target.value;
    try { localStorage.setItem("pm-corps-admin", etat.corpsAdmin); } catch { /* facultatif */ }
    $("#adm-annonce-corps").value = etat.corpsAdmin; $("#adm-modele-corps").value = etat.corpsAdmin;
    toast(etat.corpsAdmin ? `Affichage : ${etat.corpsAdmin}` : "Affichage : tous les corps");
    afficherVue(etat.vue);
  });

  let ongletAdmin = "demandes";
  $$("[data-adm-onglet]").forEach((b) => b.addEventListener("click", () => {
    ongletAdmin = b.dataset.admOnglet;
    $$("[data-adm-onglet]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    $$("[data-adm-panneau]").forEach((p) => (p.hidden = p.dataset.admPanneau !== ongletAdmin));
    if (ongletAdmin === "messagerie") rendreMessagerieAdmin();
    if (ongletAdmin === "outils") { initAdminEtat(); chargerEtatService(); }
    if (ongletAdmin === "stats") rendreBilanAdmin();
    if (ongletAdmin === "loi25") rendreBilanLoi25();
  }));

  // Capacité : serveur Small depuis le 17 novembre 2026; alerte à 850 et à 1 000 membres actifs (seuils dans prive.parametres_capacite)
  async function majCapacite() {
    const { data } = await sb.rpc("admin_membres_actifs");
    const bloc = $("#adm-capacite");
    if (!data) { bloc.hidden = true; return; }
    const { actifs, seuil, alerte } = data;
    bloc.hidden = false;
    bloc.classList.toggle("proche", actifs >= alerte && actifs < seuil);
    bloc.classList.toggle("atteint", actifs >= seuil);
    $("#adm-cap-nb").textContent = `${actifs} / ${seuil}`;
    $("#adm-cap-barre").style.width = Math.min(100, Math.round((actifs / seuil) * 100)) + "%";
    $("#adm-cap-msg").textContent = actifs >= seuil
      ? "Seuil atteint : passez le serveur Supabase à « Medium » (Project Settings › Infrastructure › Compute size) et Brevo au forfait payant, et accélérez l'approbation des demandes."
      : actifs >= alerte
        ? `On approche des ${seuil} : prévoyez dès maintenant Brevo payant, le serveur « Medium » et une approbation plus rapide.`
        : `Tout va bien. Dès ${alerte} membres actifs, vous recevrez une notification 3 fois par jour (8 h, 12 h et 18 h) jusqu'à ce que ce soit réglé. La santé de l'app (connexions, espace, tâches automatiques, demandes en attente) est aussi vérifiée chaque heure.`;
  }

  /* ---------------- Bilan annuel Loi 25 (administrateur) ----------------
     Liste des tâches à refaire chaque année avant le 13 novembre. Les cases cochées sont gardées dans bilan_loi25. */
  const BILAN_LOI25 = [
    { cle: "politique", groupe: "Documents", titre: "Relire la politique de confidentialité", aide: "Elle décrit-elle encore exactement ce que l'app recueille, pourquoi, qui y a accès et combien de temps c'est gardé ? Sinon, la mettre à jour (nouvelle version = nouvelle acceptation des membres).", lien: "politique.html" },
    { cle: "efvp", groupe: "Documents", titre: "Mettre à jour l'EFVP", aide: "Ajouter un addenda qui résume les changements de l'année (nouvelles fonctions, nouveaux fournisseurs, données hors Québec) et confirmer que les risques restent faibles." },
    { cle: "gouvernance", groupe: "Documents", titre: "Relire la page de gouvernance", aide: "Rôles, calendrier de conservation, traitement des plaintes et des incidents : tout est-il encore vrai ?", lien: "gouvernance.html" },
    { cle: "incidents", groupe: "Documents", titre: "Relire le registre des incidents", aide: "Ajouter tout incident de l'année oublié (accès non autorisé, perte, envoi par erreur), même mineur. Garder chaque entrée 5 ans." },
    { cle: "fournisseurs", groupe: "Fournisseurs", titre: "Vérifier la liste des fournisseurs", aide: "Supabase, Brevo, GitHub, Apple, Environnement Canada… Un fournisseur ajouté ou changé ? L'inscrire dans la politique et l'EFVP. L'entente de traitement des données (DPA) de Supabase est-elle signée ?" },
    { cle: "mfa", groupe: "Sécurité", titre: "Double authentification partout", aide: "Active dans l'app (Mon compte) et sur Supabase, GitHub, Apple Developer et Brevo.", auto: "mfa_admin" },
    { cle: "acces", groupe: "Sécurité", titre: "Revoir les accès et les clés", aide: "Personne d'autre n'a accès aux consoles. Remplacer toute clé ou tout jeton qui a été affiché ou partagé (GitHub, MapKit, Brevo)." },
    { cle: "conseiller", groupe: "Sécurité", titre: "Conseiller de sécurité Supabase", aide: "Supabase › Advisors › Security : aucune alerte critique (tables sans règles d'accès, fonctions ouvertes)." },
    { cle: "sauvegardes", groupe: "Sécurité", titre: "Vérifier les sauvegardes", aide: "Supabase › Database › Backups : une sauvegarde par jour, gardée 7 jours." },
    { cle: "purges", groupe: "Conservation", titre: "Purges automatiques en marche", aide: "Les effacements automatiques (demandes refusées, problèmes réglés, statistiques, signalements, échanges) ont roulé récemment sans erreur.", auto: "purges" },
    { cle: "inactifs", groupe: "Conservation", titre: "Comptes inactifs depuis 24 mois", aide: "Onglet Demandes › Inactifs 24 mois + : écrire au membre, puis supprimer le compte s'il ne revient pas dans les 30 jours.", auto: "inactifs" },
    { cle: "signalements", groupe: "Conservation", titre: "Signalements et feuilles de poste", aide: "Aucun signalement en attente. Survoler les feuilles de poste : aucun code d'accès, aucune fréquence radio, aucun numéro non public ni renseignement sur une personne.", auto: "signalements" },
    { cle: "demandes", groupe: "Droits", titre: "Demandes de droits de l'année", aide: "Chaque demande d'accès, de correction ou de suppression reçue par courriel a eu une réponse dans les 30 jours, et elle est notée." },
    { cle: "veille", groupe: "Droits", titre: "Se tenir informé", aide: "Lire les nouveautés de la Commission d'accès à l'information (cai.gouv.qc.ca) de l'année : un changement à la loi ou aux lignes directrices ?" },
  ];
  const ECHEANCE_BILAN = "11-13"; // chaque année, le 13 novembre
  let bilanAnnee = new Date().getFullYear();
  let bilanFaits = new Map();
  async function compterBilanLoi25() {
    if (!estAdmin()) return;
    const an = new Date().getFullYear();
    const { data } = await sb.from("bilan_loi25").select("tache").eq("annee", an);
    const reste = BILAN_LOI25.length - (data || []).length;
    const proche = new Date() >= new Date(`${an}-10-01T00:00`);
    const b = $("#adm-loi25-nb");
    b.textContent = reste; b.hidden = !(proche && reste > 0);
  }
  async function rendreBilanLoi25() {
    const sel = $("#bl-annee");
    const anCourant = new Date().getFullYear();
    if (!sel.options.length) {
      for (let a = anCourant; a >= 2026; a--) sel.add(new Option(`Bilan ${a}`, a));
      sel.addEventListener("change", () => { bilanAnnee = +sel.value; rendreBilanLoi25(); });
    }
    sel.value = bilanAnnee;
    const [{ data: faits, error }, { data: auto }] = await Promise.all([
      sb.from("bilan_loi25").select("tache, fait_le").eq("annee", bilanAnnee),
      sb.rpc("admin_bilan_auto"),
    ]);
    if (error) { $("#bl-liste").innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    bilanFaits = new Map((faits || []).map((f) => [f.tache, f.fait_le]));
    const n = bilanFaits.size, total = BILAN_LOI25.length;
    const echeance = new Date(`${bilanAnnee}-${ECHEANCE_BILAN}T23:59`);
    $("#bl-echeance").textContent = n === total ? `Bilan ${bilanAnnee} complété ✓ Prochain bilan avant le 13 novembre ${bilanAnnee + 1}.` : `À faire avant le ${echeance.toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}.`;
    $("#bl-compte").textContent = `${n} sur ${total} tâches faites`;
    $("#bl-barre").style.width = Math.round((n / total) * 100) + "%";
    // Vérifications automatiques (état actuel)
    const a = auto || {};
    const purgesOk = (a.purges || []).every((p) => !p.statut || p.statut === "succeeded");
    const etats = {
      mfa_admin: a.mfa_admin ? ["ok", "Double authentification active sur ce compte"] : ["alerte", "Double authentification pas encore activée dans l'app (Mon compte)"],
      purges: purgesOk ? ["ok", "Purges automatiques : aucune erreur"] : ["alerte", "Une purge automatique a échoué : voir Supabase › Cron"],
      inactifs: a.inactifs ? ["alerte", `${a.inactifs} compte${a.inactifs > 1 ? "s" : ""} inactif${a.inactifs > 1 ? "s" : ""} depuis plus de 24 mois`] : ["ok", "Aucun compte inactif depuis 24 mois"],
      signalements: a.signalements ? ["alerte", `${a.signalements} signalement${a.signalements > 1 ? "s" : ""} à traiter`] : ["ok", "Aucun signalement en attente"],
    };
    $("#bl-auto").innerHTML = `<b>Vérifications automatiques</b>` + Object.values(etats).map(([t, txt]) => `<span class="bl-etat ${t}">${t === "ok" ? "✓" : "!"} ${esc(txt)}</span>`).join("");
    let groupe = "";
    $("#bl-liste").innerHTML = BILAN_LOI25.map((t) => {
      const fait = bilanFaits.get(t.cle);
      const tete = t.groupe !== groupe ? `<h4 class="bl-groupe">${esc((groupe = t.groupe))}</h4>` : "";
      const alerte = t.auto && etats[t.auto] && etats[t.auto][0] === "alerte";
      return `${tete}<label class="bl-tache${fait ? " fait" : ""}">
        <input type="checkbox" data-bl="${t.cle}"${fait ? " checked" : ""}>
        <span><b>${esc(t.titre)}${alerte ? ` <em class="bl-alerte">à vérifier</em>` : ""}</b><small>${esc(t.aide)}${t.lien ? ` <a href="${t.lien}" target="_blank" rel="noopener">Ouvrir ↗</a>` : ""}</small>
        ${fait ? `<small class="bl-date">Fait le ${esc(new Date(fait).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" }))}</small>` : ""}</span>
      </label>`;
    }).join("");
    $$("[data-bl]", $("#bl-liste")).forEach((c) => c.addEventListener("change", async () => {
      c.disabled = true;
      const { error: e } = c.checked
        ? await sb.from("bilan_loi25").upsert({ annee: bilanAnnee, tache: c.dataset.bl, fait_le: new Date().toISOString() })
        : await sb.from("bilan_loi25").delete().eq("annee", bilanAnnee).eq("tache", c.dataset.bl);
      if (e) { c.checked = !c.checked; c.disabled = false; return toast(traduireErreur(e)); }
      if (c.checked && bilanFaits.size + 1 === BILAN_LOI25.length) toast(`Bilan ${bilanAnnee} complété. Bravo !`);
      rendreBilanLoi25(); compterBilanLoi25();
    }));
  }
  // Bilan (tableau de bord) : agrégats seulement, aucun suivi individuel
  const NOMS_SECTIONS = { accueil: "Accueil", paie: "Paie (onglet)", meteo: "Météo et 511", csr: "Lois · articles", "lois-vitesse": "Lois · vitesses", "lois-frais": "Lois · frais judiciaires", "lois-favoris": "Lois · favoris", "lois-constats": "Lois · historique des constats", constats: "Historique des constats", statscsr: "Statistiques CSR",
    carte: "Carte", horaire: "Horaire", "stats-paie": "Paie", "stats-banques": "Banques", "stats-ts": "Temps supplémentaire", "stats-depenses": "Dépenses", "stats-retraite": "Retraite", "stats-mois": "Heures du mois", "stats-annee": "Année",
    feuille: "Feuille de poste", "horaire-poste": "Horaire du poste", "ts-poste": "TS du poste", forum: "Forum", messages: "Messages", convention: "Contrat de travail", compte: "Réglages", idees: "Idées", corps: "Corps de police" };
  async function rendreBilanAdmin() {
    const el = $("#adm-stats");
    el.innerHTML = `<p class="aide">Chargement…</p>`;
    const [{ data: b, error }, { data: cap }, { data: usage }] = await Promise.all([sb.rpc("admin_tableau_bord"), sb.rpc("admin_capacite"), sb.rpc("admin_utilisation", { p_jours: 30 })]);
    if (error) { el.innerHTML = ""; return toast(traduireErreur(error)); }
    const m = b.membres, a = b.adoption, ap = Math.max(1, m.approuves);
    const pct = (n) => `${Math.round((100 * n) / ap)} %`;
    const tuile = (n, l, s) => `<div class="adm-tuile"><b>${n}</b><span>${esc(l)}</span>${s ? `<small>${esc(s)}</small>` : ""}</div>`;
    const barres = (liste, cle = "nom") => { const max = Math.max(1, ...liste.map((x) => x.n)); return `<ul class="adm-barres">${liste.map((x) => `<li><span>${esc(x[cle])}${x.corps && x.corps !== x[cle] ? `<small>${esc(x.corps)}</small>` : ""}</span><i style="--p:${(100 * x.n) / max}%"></i><b>${x.n}</b></li>`).join("")}</ul>`; };
    const sem = b.inscriptions || [];
    // Capacité du serveur (forfait gratuit de Supabase) : ce que la base peut mesurer elle-même
    const taille = (o) => o >= 1e9 ? `${(o / 1e9).toFixed(2).replace(".", ",")} Go` : o >= 1e6 ? `${(o / 1e6).toFixed(1).replace(".", ",")} Mo` : `${Math.round(o / 1e3)} ko`;
    const jauge = (nom, val, max, txt, note) => {
      const p = Math.min(100, (100 * val) / max), niveau = p >= 90 ? "rouge" : p >= 70 ? "orange" : "vert";
      return `<div class="adm-jauge ${niveau}"><div class="adm-jauge-tete"><b>${esc(nom)}</b><span>${esc(txt)}</span></div><i style="--p:${Math.max(p, 1.5)}%"></i><small>${p < 1 ? "moins de 1" : Math.round(p)} % utilisé${note ? " · " + esc(note) : ""}</small></div>`;
    };
    const capHtml = cap ? `
      <h3 class="intertitre">Capacité du serveur <small class="adm-forfait">Supabase · forfait Pro</small></h3>
      <div class="adm-jauges">
        ${jauge("Base de données", cap.base_octets, 8e9, `${taille(cap.base_octets)} sur 8 Go`)}
        ${jauge("Fichiers (photos, feuilles)", cap.stockage_octets, 100e9, `${taille(cap.stockage_octets)} sur 100 Go`, `${cap.fichiers} fichier${cap.fichiers > 1 ? "s" : ""}`)}
        ${jauge("Utilisateurs actifs ce mois-ci", cap.actifs_30j, 100000, `${cap.actifs_30j.toLocaleString("fr-CA")} sur 100 000`, `${cap.comptes} comptes au total`)}
        ${jauge("Connexions à la base en ce moment", cap.connexions, cap.connexions_max, `${cap.connexions} sur ${cap.connexions_max}`, "la plupart sont des services internes de Supabase")}
      </div>
      <p class="aide">Quantités incluses dans le forfait Pro. Non mesurables d'ici : la <b>bande passante</b> (250 Go par mois) et les <b>appels de fonctions</b> (2 millions par mois). Consultez-les dans <a href="https://supabase.com/dashboard/org/lkfsaapbrnipntaalrau/usage" target="_blank" rel="noopener">Supabase › Usage</a>. Le projet n'est plus mis en pause et la base est sauvegardée chaque jour par Supabase.</p>` : "";
    el.innerHTML = capHtml + `
      <h3 class="intertitre">Membres</h3>
      <div class="adm-tuiles">${tuile(m.approuves, "membres approuvés")}${tuile(m.attente, "demandes en attente")}${tuile(b.actifs.j7, "actifs 7 jours", pct(b.actifs.j7))}${tuile(b.actifs.j30, "actifs 30 jours", pct(b.actifs.j30))}</div>
      <h3 class="intertitre">Fonctions utilisées</h3>
      <div class="adm-tuiles">${tuile(a.rotation, "rotation configurée", pct(a.rotation))}${tuile(a.notifications, "notifications activées", pct(a.notifications))}${tuile(a.paie, "paie SQ remplie")}${tuile(a.calendrier_abonne, "calendrier abonné")}${tuile(a.evenements, "utilisent le calendrier")}${tuile(a.echeances, "ont des échéances")}${tuile(a.horaires_poste, "horaires de poste publiés")}${tuile(a.ts_attribues, "TS attribués")}${tuile(a.messages_30j, "messages (30 jours)")}${tuile(a.forum_30j, "sujets au forum (30 jours)")}${tuile(a.idees, "idées proposées")}</div>
      <h3 class="intertitre">Sections les plus ouvertes <small class="adm-forfait">30 derniers jours · anonyme</small></h3>
      ${usage && usage.length ? barres(usage.map((x) => ({ nom: `${NOMS_SECTIONS[x.section] || x.section}${x.j7 ? ` · ${x.j7} cette semaine` : ""}`, n: x.n }))) : `<p class="aide">Pas encore de données : les compteurs commencent aujourd'hui.</p>`}
      <p class="aide">Une section compte au plus une fois par jour et par appareil. Aucun nom ni identifiant n'est enregistré : seulement le total par jour.</p>
      <h3 class="intertitre">Membres par corps de police</h3>${barres(b.par_corps)}
      <h3 class="intertitre">Postes les plus représentés</h3>${barres(b.par_poste)}
      <h3 class="intertitre">Nouvelles demandes par semaine</h3>${sem.length ? barres(sem.map((x) => ({ nom: "Semaine du " + dateCourte(x.semaine), n: x.n }))) : `<p class="aide">Aucune demande depuis 10 semaines.</p>`}
      <p class="aide">Mis à jour le ${esc(new Date(b.genere_le).toLocaleString("fr-CA", { dateStyle: "medium", timeStyle: "short" }))}.</p>`;
  }

  async function rendreMessagerieAdmin() {
    if (!estAdmin()) return;
    const moi = etat.profil.id;
    const comptes = await comptesApprouves();
    // Nouvelle conversation : policiers approuvés, regroupés par corps
    const parCorps = {};
    comptes.filter((c) => c.statut === "approuve" && corpsVisible(corpsDe(c))).forEach((c) => (parCorps[corpsDe(c)] = parCorps[corpsDe(c)] || []).push(c));
    $("#adm-conv-nouveau").innerHTML = `<option value="">+ Écrire à un policier…</option>` + Object.keys(parCorps).sort((a, b) => a.localeCompare(b, "fr")).map((k) =>
      `<optgroup label="${esc(k)}">${parCorps[k].sort((a, b) => nomCompte(a).localeCompare(nomCompte(b), "fr")).map((c) => `<option value="${c.id}">${esc((c.grade ? c.grade + " " : "") + nomCompte(c))}${c.unite ? " · " + esc(c.unite) : ""}</option>`).join("")}</optgroup>`).join("");
    const { data, error } = await sb.from("messages").select("id, expediteur, destinataire, contenu, cree_le, lu_le").order("cree_le", { ascending: false }).limit(2000);
    const el = $("#adm-conv");
    if (error) { el.innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    const convs = new Map();
    for (const m of data || []) {
      const autre = m.expediteur === moi ? m.destinataire : m.expediteur;
      if (!autre) continue;
      if (!convs.has(autre)) convs.set(autre, { autre, dernier: m, nonLus: 0 });
      if (m.destinataire === moi && !m.lu_le) convs.get(autre).nonLus++;
    }
    const groupes = {};
    for (const c of convs.values()) {
      const p = comptes.find((x) => x.id === c.autre) || { nom_complet: "Compte supprimé", corps_police: "" };
      c.p = p;
      const k = corpsDe(p);
      if (!corpsVisible(k)) continue;
      (groupes[k] = groupes[k] || []).push(c);
    }
    const cles = Object.keys(groupes).sort((a, b) => a.localeCompare(b, "fr"));
    const toutes = cles.flatMap((k) => groupes[k]);
    const urls = await urlsAvatars(toutes.map((c) => c.p.avatar_path));
    let i = 0;
    el.innerHTML = cles.length ? cles.map((k) => {
      const nl = groupes[k].reduce((t, c) => t + c.nonLus, 0);
      return `<h4 class="groupe-corps"><span>${esc(k)}</span>${nl ? `<b class="nl">${nl} non lu${nl > 1 ? "s" : ""}</b>` : `<b>${groupes[k].length}</b>`}</h4>
      <ul class="liste-conv">${groupes[k].map((c) => {
        const deMoi = c.dernier.expediteur === moi;
        return `<li><button class="conv ${c.nonLus ? "non-lu" : ""}" data-adm-conv="${c.autre}">
          ${htmlAvatar(c.p, urls[i++])}
          <span class="conv-txt"><span class="conv-haut"><b>${esc((c.p.grade ? c.p.grade + " " : "") + nomCompte(c.p))}</b><small>${esc(jourFr(c.dernier.cree_le) === "Aujourd'hui" ? heureFr(c.dernier.cree_le) : jourFr(c.dernier.cree_le))}</small></span>
          <span class="conv-apercu">${deMoi ? "Vous : " : ""}${esc(c.dernier.contenu.slice(0, 90))}</span></span>
          ${c.nonLus ? `<b class="conv-badge">${c.nonLus}</b>` : ""}</button></li>`;
      }).join("")}</ul>`;
    }).join("") : `<p class="vide">Aucune conversation${etat.corpsAdmin ? " pour ce corps de police" : ""}. Choisissez un policier ci-dessus pour lui écrire.</p>`;
    $$("[data-adm-conv]", el).forEach((b) => b.addEventListener("click", () => ouvrirDepuisAdmin(b.dataset.admConv)));
  }
  function ouvrirDepuisAdmin(id) { msg.ouvrir = id; afficherVue("messages"); }
  $("#adm-conv-nouveau").addEventListener("change", (e) => { if (e.target.value) ouvrirDepuisAdmin(e.target.value); e.target.value = ""; });


  /* ---------------- Carte personnalisée selon le corps de police ----------------
     Couches utiles en premier et activées par défaut, autres couches regroupées,
     territoire du policier surligné, choix mémorisés par corps. L'administrateur suit le corps choisi en haut. */
  const COUCHES = ["mien", "sq", "mun", "aut", "km", "sorties", "bur", "limites", "cam", "autres", "reperes"];
  const PROFILS_CARTE = {
    sq: { utiles: ["mien", "sq", "aut", "km", "bur", "sorties", "mun", "reperes"], defauts: { mien: 1, sq: 1, mun: 1, aut: 1, km: 1, reperes: 1 } },
    municipal: { utiles: ["mien", "mun", "limites", "km", "cam", "autres", "reperes"], defauts: { mien: 1, mun: 1, limites: 1, km: 1, cam: 1, autres: 1, reperes: 1 } },
    autochtone: { utiles: ["mien", "mun", "limites", "km", "autres", "reperes"], defauts: { mien: 1, mun: 1, limites: 1, km: 1, autres: 1, reperes: 1 } },
    autre: { utiles: ["sq", "mun", "aut", "km", "reperes"], defauts: { sq: 1, mun: 1, aut: 1, km: 1, reperes: 1 } },
  };
  function profilCarte() {
    const admin = estAdmin() && etat.corpsAdmin;
    const corps = (admin ? etat.corpsAdmin : (etat.profil && etat.profil.corps_police) || "").trim();
    const unite = admin ? "" : ((etat.profil && etat.profil.unite) || "").trim();
    if (/s[ûu]ret[ée] du qu[ée]bec/i.test(corps)) return { type: "sq", corps: "Sûreté du Québec", unite };
    const c = (etat.corps || []).find((x) => norm(x.nom) === norm(corps));
    if (c) return { type: c.type === "autochtone" ? "autochtone" : "municipal", corps: c.nom, unite, c };
    return { type: "autre", corps, unite };
  }
  const cleCouches = (pr) => `pm-couches:${pr.type}:${pr.corps}`;
  function lireCouches(pr) { try { return JSON.parse(localStorage.getItem(cleCouches(pr))); } catch { return null; } }
  function sauverCouches() {
    if (!etat.profilCarte) return;
    const etatC = Object.fromEntries(COUCHES.map((k) => [k, $("#c-" + k) && $("#c-" + k).checked ? 1 : 0]));
    try { localStorage.setItem(cleCouches(etat.profilCarte), JSON.stringify(etatC)); } catch { /* facultatif */ }
  }
  function appliquerCouches(valeurs) {
    for (const k of COUCHES) {
      const cb = $("#c-" + k);
      if (!cb) continue;
      const v = !!valeurs[k];
      if (cb.checked !== v) { cb.checked = v; cb.dispatchEvent(new Event("change")); }
    }
  }
  function ordonnerLegende(pr) {
    const corpsEl = $("#legende-corps");
    let autres = $(".legende-autres", corpsEl);
    if (!autres) {
      autres = document.createElement("details");
      autres.className = "legende-autres";
      autres.innerHTML = `<summary>Autres couches</summary><div class="legende-autres-corps"></div>`;
      corpsEl.appendChild(autres);
    }
    const boite = $(".legende-autres-corps", autres);
    const ligne = (k) => $("#c-" + k) && $("#c-" + k).closest("label");
    const utiles = PROFILS_CARTE[pr.type].utiles;
    utiles.forEach((k) => { const l = ligne(k); if (l) corpsEl.insertBefore(l, autres); });
    COUCHES.filter((k) => !utiles.includes(k)).forEach((k) => { const l = ligne(k); if (l) boite.appendChild(l); });
    autres.hidden = !boite.children.length;
    let reinit = $(".legende-reinit", corpsEl);
    if (!reinit) {
      reinit = document.createElement("button");
      reinit.type = "button"; reinit.className = "lien legende-reinit"; reinit.textContent = "Couches par défaut de mon corps";
      reinit.addEventListener("click", () => { try { localStorage.removeItem(cleCouches(etat.profilCarte)); } catch { /* facultatif */ } appliquerCouches(PROFILS_CARTE[etat.profilCarte.type].defauts); toast("Couches par défaut rétablies"); });
      corpsEl.appendChild(reinit);
    }
    const p = $("#legende-profil");
    p.hidden = pr.type === "autre";
    p.textContent = pr.type === "autre" ? "" : `Couches pour : ${pr.corps}${pr.unite ? " · " + pr.unite : ""}`;
  }
  // Territoire du policier (poste SQ ou corps municipal/autochtone), surligné en violet
  async function dessinerMonTerritoire(pr, centrer) {
    const carte = etat.carte;
    if (!etat.couches.mien) etat.couches.mien = L.layerGroup();
    const g = etat.couches.mien;
    g.clearLayers();
    let titre = "", bornes = null;
    const style = { color: getComputedStyle(document.documentElement).getPropertyValue("--marque").trim() || "#6A3FE0", weight: 3, dashArray: "6 5", fillOpacity: 0.06 };
    try {
      if (pr.type === "sq" && pr.unite) {
        const bureaux = await charger("sq_bureaux.geojson");
        const f = bureaux.features.find((x) => norm(nomBureau(x.properties.NOM_ENT || "")) === norm(pr.unite) || norm(x.properties.NOM_UNIT || "") === norm(pr.unite))
          || bureaux.features.find((x) => norm(nomBureau(x.properties.NOM_ENT || "")).includes(norm(pr.unite)));
        if (f) {
          const pp = f.properties, unite = pp.NOM_UNIT;
          titre = nomBureau(pp.NOM_ENT);
          const fichier = pp.CAT_UNIT === "Poste autoroutier" ? "sq_autoroutier.geojson" : "sq_postes.geojson";
          const fc = await charger(fichier);
          const terr = fc.features.filter((x) => x.properties.NOM_UNIT === unite);
          if (terr.length) { const l = L.geoJSON({ type: "FeatureCollection", features: terr }, { interactive: false, style: pp.CAT_UNIT === "Poste autoroutier" ? { ...style, weight: 7, dashArray: null, opacity: 0.8 } : style }).addTo(g); bornes = l.getBounds(); }
          const [lon, lat] = f.geometry.coordinates;
          L.circleMarker([lat, lon], { radius: 7, color: "#fff", weight: 2.5, fillColor: style.color, fillOpacity: 1 }).bindTooltip(titre).addTo(g);
          bornes = bornes ? bornes.extend([lat, lon]) : L.latLngBounds([[lat, lon]]);
        }
      } else if ((pr.type === "municipal" || pr.type === "autochtone") && pr.c) {
        titre = pr.c.nom;
        const toutes = await charger("municipalites_hors_sq.geojson");
        const noms = new Set((pr.c.municipalites || []).map(norm));
        const fs = toutes.features.filter((x) => noms.has(norm(x.properties.nom)));
        if (fs.length) { const l = L.geoJSON({ type: "FeatureCollection", features: fs }, { interactive: false, style }).addTo(g); bornes = l.getBounds(); }
      }
    } catch { /* données pas encore chargées */ }
    $("#ligne-mien").hidden = !g.getLayers().length;
    $("#txt-mien").textContent = titre ? `Mon territoire · ${titre}` : "Mon territoire";
    if ($("#c-mien").checked && g.getLayers().length) g.addTo(carte); else carte.removeLayer(g);
    if (centrer && bornes && bornes.isValid()) carte.fitBounds(bornes.pad(0.2), { maxZoom: 12 });
    // Raccourci en tête du menu des postes
    await etat.choixUnitePret;
    const sel = $("#choix-unite");
    $$("optgroup[data-mien]", sel).forEach((o) => o.remove());
    let val = null;
    if (pr.type === "sq" && titre) { const bureaux = await charger("sq_bureaux.geojson"); const i = bureaux.features.findIndex((x) => nomBureau(x.properties.NOM_ENT || "") === titre); if (i >= 0) val = "b:" + i; }
    else if (pr.c) val = "c:" + pr.c.nom;
    if (val && sel.options.length > 1) {
      const og = document.createElement("optgroup");
      og.label = "Mon corps de police"; og.dataset.mien = "1";
      og.innerHTML = `<option value="${esc(val)}">★ ${esc(titre || pr.corps)}</option>`;
      sel.insertBefore(og, sel.options[1].parentElement === sel ? sel.options[1] : sel.options[1].parentElement);
    }
  }
  async function personnaliserCarte() {
    if (!etat.carte) return;
    if (!etat.corps || !etat.corps.length) await chargerCorps();
    const pr = profilCarte();
    const cle = `${pr.type}|${pr.corps}|${pr.unite}`;
    if (etat.cleCarte === cle) return;
    etat.cleCarte = cle; etat.profilCarte = pr;
    ordonnerLegende(pr);
    appliquerCouches(lireCouches(pr) || PROFILS_CARTE[pr.type].defauts);
    await dessinerMonTerritoire(pr, true); // recentre sur le territoire à l'ouverture et à chaque changement de corps
  }
  $("#c-mien").addEventListener("change", (e) => { if (!etat.couches || !etat.couches.mien) return; e.target.checked ? etat.couches.mien.addTo(etat.carte) : etat.carte.removeLayer(etat.couches.mien); });
  $("#legende-corps").addEventListener("change", (e) => { if (e.target.matches("input[type=checkbox]")) setTimeout(sauverCouches, 0); });

  // Configuration de la rotation
  let modelesAdmin = [];
  async function chargerModelesAdmin() {
    const { data } = await sb.from("modeles_rotation").select("*").order("nom");
    modelesAdmin = (data || []).filter((m) => (estAdmin() ? !m.corps || corpsVisible(m.corps) : (!m.hybride || estSQ())));
    const g = $("#hr-modeles-admin");
    g.innerHTML = modelesAdmin.map((m) => `<option value="m:${m.id}">${esc(m.nom)}</option>`).join("");
    g.hidden = !modelesAdmin.length;
    return modelesAdmin;
  }
  function ouvrirConfig() {
    const c = cibleEdition().config;
    hr.brouillon = { cycle: c ? [...c.cycle] : MODELES["4-4J"].split(""), debut: c ? c.debut : aujourdhuiISO(), heures: { ...HEURES_DEFAUT, ...(c && c.heures) }, hybride: !!(c && c.hybride), autoroute: !!(c && c.autoroute) };
    $("#hr-hybride").checked = hr.brouillon.hybride;
    $("#hr-autoroute").checked = hr.brouillon.autoroute;
    // Quarts de 12 h la fin de semaine : horaire hybride autoroutier de la Sûreté du Québec seulement
    $(".hr-hybride").hidden = !(estSQ() || hr.cible === "conjoint" || hr.brouillon.hybride);
    chargerModelesAdmin().then(() => { if (c && c.modele && String(c.modele).startsWith("m:")) $("#hr-modele").value = c.modele; });
    $("#hr-modele").value = c ? (c.modele || "perso") : "4-4J";
    $("#hr-debut").value = hr.brouillon.debut;
    { const og = $("#hr-modele optgroup.seulement-sq"); if (og) { og.hidden = og.disabled = !estSQ(); } }
    $("#hr-equipe-bloc").hidden = !(MODELES_SQ[$("#hr-modele").value] && MODELES_SQ[$("#hr-modele").value].debut);
    if (c && c.equipe) $("#hr-equipe").value = String(c.equipe);
    $("#hr-form").hidden = false;
    rendreBrouillon();
    rendreHoraire();
  }
  function rendreBrouillon() {
    const b = hr.brouillon;
    $("#hr-longueur").textContent = b.cycle.length;
    $("#hr-cycle").innerHTML = b.cycle.map((q, i) => `<button type="button" class="q q-${q}" data-i="${i}" aria-label="Jour ${i + 1} : ${QUARTS[q].nom}">${q}<small>${i + 1}</small></button>`).join("");
    $$("#hr-cycle button").forEach((btn) => btn.addEventListener("click", () => {
      const i = +btn.dataset.i;
      b.cycle[i] = QUARTS_CYCLE[(QUARTS_CYCLE.indexOf(b.cycle[i]) + 1) % QUARTS_CYCLE.length];
      $("#hr-modele").value = "perso";
      rendreBrouillon();
    }));
    $("#hr-heures").innerHTML = ["J", "S", "N"].map((k) => `<div class="ligne"><span><i class="q q-${k}"></i>${QUARTS[k].nom}</span>
      <input type="time" data-h="${k}" data-pos="0" value="${esc(b.heures[k][0])}" aria-label="${QUARTS[k].nom} : début">
      <input type="time" data-h="${k}" data-pos="1" value="${esc(b.heures[k][1])}" aria-label="${QUARTS[k].nom} : fin"></div>`).join("");
    $$("#hr-heures input").forEach((inp) => inp.addEventListener("change", () => { b.heures[inp.dataset.h][+inp.dataset.pos] = inp.value; }));
    $("#hr-heures").hidden = $("#hr-heures-titre").hidden = !!b.hybride;
    $(".hr-autoroute").hidden = !b.hybride;
    const ha = $("#hr-hybride-heures");
    if (ha) { ha.hidden = !b.hybride; ha.textContent = b.autoroute ? "Semaine : 6 h 30-15 h 30, 14 h 30-23 h 30, 22 h 30-7 h 30 · Fin de semaine : 6 h 30-18 h 30, 18 h 30-6 h 30" : "Semaine : 7 h-16 h, 15 h-0 h, 23 h-8 h · Fin de semaine : 7 h-19 h, 19 h-7 h"; }
  }
  $("#hr-hybride").addEventListener("change", (e) => { hr.brouillon.hybride = e.target.checked; rendreBrouillon(); });
  $("#hr-autoroute").addEventListener("change", (e) => { hr.brouillon.autoroute = e.target.checked; rendreBrouillon(); });
  $("#hr-modele").addEventListener("change", (e) => {
    if (MODELES[e.target.value]) {
      hr.brouillon.cycle = MODELES[e.target.value].split("");
      if (MODELES_HEURES[e.target.value]) hr.brouillon.heures = { ...MODELES_HEURES[e.target.value] };
      const sq = MODELES_SQ[e.target.value];
      if (sq) {
        hr.brouillon.hybride = !!sq.hybride; if ($("#hr-hybride")) $("#hr-hybride").checked = !!sq.hybride;
        // Poste autoroutier dans le profil : quarts décalés de 30 minutes cochés d'office (modifiable)
        if (sq.hybride && hr.cible !== "conjoint") { hr.brouillon.autoroute = /^poste autoroutier/i.test(etat.profil.unite || ""); $("#hr-autoroute").checked = hr.brouillon.autoroute; }
        if (sq.heures) hr.brouillon.heures = { ...sq.heures };
        if (sq.debut) { const deb = debutEquipeSQ(e.target.value, $("#hr-equipe").value); hr.brouillon.debut = deb; $("#hr-debut").value = deb; }
        if (sq.gabarit) toast("Gabarit conforme au contrat : ajustez les cases pour qu'elles correspondent à l'horaire affiché à votre poste");
      }
      $("#hr-equipe-bloc").hidden = !(sq && sq.debut);
      rendreBrouillon();
    } else $("#hr-equipe-bloc").hidden = true;
    const m = e.target.value.startsWith("m:") && modelesAdmin.find((x) => "m:" + x.id === e.target.value);
    if (m) {
      hr.brouillon.cycle = [...m.cycle];
      if (m.heures) hr.brouillon.heures = { ...HEURES_DEFAUT, ...m.heures };
      hr.brouillon.hybride = !!m.hybride; $("#hr-hybride").checked = hr.brouillon.hybride;
      rendreBrouillon();
      toast(`Modèle « ${m.nom} » appliqué : choisissez le premier jour du cycle`);
    }
  });
  $("#hr-ajout-jour").addEventListener("click", () => { if (hr.brouillon.cycle.length < 84) { hr.brouillon.cycle.push("C"); $("#hr-modele").value = "perso"; rendreBrouillon(); } });
  $("#hr-retrait-jour").addEventListener("click", () => { if (hr.brouillon.cycle.length > 1) { hr.brouillon.cycle.pop(); $("#hr-modele").value = "perso"; rendreBrouillon(); } });
  $("#hr-commencer").addEventListener("click", () => (hr.cible === "conjoint" ? ouvrirConfig() : ouvrirAssist()));
  $("#hr-config").addEventListener("click", ouvrirConfig);
  $("#hr-annuler").addEventListener("click", () => { $("#hr-form").hidden = true; rendreHoraire(); });
  $("#hr-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const debut = $("#hr-debut").value;
    if (!debut) { $("#hr-debut").focus(); return toast("Choisissez le premier jour du cycle"); }
    const cible = cibleEdition();
    const ancien = cible.config;
    cible.config = { cycle: hr.brouillon.cycle, debut, heures: hr.brouillon.heures, modele: $("#hr-modele").value || "perso", hybride: !!hr.brouillon.hybride, ...(hr.brouillon.hybride && hr.brouillon.autoroute ? { autoroute: true } : {}),
      ...(MODELES_SQ[$("#hr-modele").value] && MODELES_SQ[$("#hr-modele").value].debut ? { equipe: +$("#hr-equipe").value } : {}) };
    try {
      await sauverHoraire();
      $("#hr-form").hidden = true;
      rendreHoraire();
      toast("Rotation enregistrée");
    } catch (e) { cible.config = ancien; toast(traduireErreur(e)); }
  });

  /* ---------------- Assistant de configuration de l'horaire ----------------
     3 étapes : 1) quel horaire 2) où vous êtes dans le cycle 3) les heures. Ensuite : invitation aux rappels. */
  const assist = { etape: 1, modele: null, cycle: null, debut: null, heures: null, hybride: false, autoroute: false, equipe: 2 };
  const NOMS_ROTATIONS = {
    "SQ-H1": ["Horaire hybride H1", "9 h en semaine, 12 h la fin de semaine · cycle de 35 jours"],
    "SQ-H2": ["Horaire H2", "Quarts de 12 h · gabarit à ajuster"], "SQ-H3-9": ["Horaire H3 (9 h)", "Gabarit à ajuster"], "SQ-H3-12": ["Horaire H3 (12 h)", "Gabarit à ajuster"],
    "SQ-4-3": ["4 jours, 3 congés (9 h)", "Enquêtes, bureau"],
    "4-4JN": ["4-4 jour et nuit", "4 jours, 4 congés, 4 nuits, 4 congés"], "dupont": ["Dupont", "Quarts de 12 h · cycle de 28 jours"],
    "3-3JN": ["3-3 jour et nuit", "3 jours, 3 congés, 3 nuits, 3 congés"], "4-3-3-4JN": ["4-3-3-4 jour et nuit", "Quarts de 12 h · cycle de 28 jours"],
    "2-3-2": ["2-3-2 (Pitman)", "Quarts de 12 h · cycle de 14 jours"], "5-2": ["5-2", "Du lundi au vendredi"], "4-4J": ["4-4 jour", "4 jours, 4 congés"],
    "swing": ["Swing 7-7-7 (8 h)", "Jour, soir, nuit · cycle de 28 jours"],
  };
  function choixRotations() {
    const sq = estSQ();
    const liste = sq ? ["SQ-H1", "SQ-H2", "SQ-H3-9", "SQ-H3-12", "SQ-4-3", "4-4JN", "dupont", "5-2"] : ["4-4JN", "dupont", "3-3JN", "4-3-3-4JN", "2-3-2", "swing", "4-4J", "5-2"];
    return liste.map((id) => ({ id, nom: NOMS_ROTATIONS[id][0], desc: NOMS_ROTATIONS[id][1] }))
      .concat(modelesAdmin.map((m) => ({ id: "m:" + m.id, nom: m.nom, desc: `Cycle de ${m.cycle.length} jours` })));
  }
  function choisirModeleAssist(id) {
    assist.modele = id;
    const m = id.startsWith("m:") && modelesAdmin.find((x) => "m:" + x.id === id);
    assist.cycle = m ? [...m.cycle] : MODELES[id].split("");
    const sq = MODELES_SQ[id];
    assist.hybride = !!(m ? m.hybride : sq && sq.hybride);
    assist.autoroute = assist.hybride && /^poste autoroutier/i.test(etat.profil.unite || "");
    assist.heures = { ...HEURES_DEFAUT, ...((m && m.heures) || (sq && sq.heures) || MODELES_HEURES[id] || {}) };
    assist.debut = sq && sq.debut ? debutEquipeSQ(id, assist.equipe) : null;
  }
  function apercuAssist() {
    if (!assist.debut) return "";
    const conf = { cycle: assist.cycle, debut: assist.debut, heures: assist.heures, hybride: assist.hybride, autoroute: assist.autoroute };
    const auj = aujourdhuiISO();
    return `<div class="assist-apercu">${Array.from({ length: 14 }, (_, i) => {
      const iso = isoDe(jourUTC(auj) + i), q = quartDu(iso, { config: conf, exceptions: {} });
      return `<span class="${i === 0 ? "auj" : ""}"><small>${esc(new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short" }).replace(".", ""))}</small><b>${Number(iso.slice(8))}</b><i class="q q-${esc(q.code || "C")}">${esc(q.code || "–")}</i></span>`;
    }).join("")}</div><p class="assist-aide">Vos 14 prochains jours. Si ce n'est pas votre horaire, changez votre réponse ci-dessus.</p>`;
  }
  function rendreAssist() {
    const e = assist.etape, corps = $("#assist-corps");
    $$(".assist-etapes i").forEach((x, i) => x.classList.toggle("fait", i < e));
    $("#assist-sur").textContent = e <= 3 ? `Étape ${e} de 3` : "C'est prêt";
    $("#assist-retour").hidden = e === 1 || e === 4;
    $("#assist-suivant").disabled = (e === 1 && !assist.modele) || (e === 2 && !assist.debut);
    if (e === 1) {
      $("#assist-titre").textContent = "Quel horaire faites-vous ?";
      $("#assist-aide").textContent = "Choisissez votre rotation. Vous pourrez ajuster chaque jour plus tard.";
      corps.innerHTML = `<div class="assist-choix">${choixRotations().map((r) => `<button type="button" data-rot="${esc(r.id)}" aria-pressed="${assist.modele === r.id}"><b>${esc(r.nom)}</b><small>${esc(r.desc)}</small></button>`).join("")}
        <button type="button" data-rot="perso"><b>Autre rotation</b><small>Je la crée moi-même, jour par jour</small></button></div>`;
      $$("[data-rot]", corps).forEach((b) => b.addEventListener("click", () => {
        if (b.dataset.rot === "perso") { fermerAssist(true); afficherVue("horaire"); setTimeout(() => { ouvrirConfig(); $("#hr-modele").value = "perso"; }, 250); return; }
        choisirModeleAssist(b.dataset.rot); rendreAssist();
      }));
      $("#assist-suivant").textContent = "Suivant";
    } else if (e === 2) {
      $("#assist-titre").textContent = "Où en êtes-vous dans le cycle ?";
      if (MODELES_SQ[assist.modele] && MODELES_SQ[assist.modele].debut) {
        $("#assist-aide").textContent = "Choisissez votre équipe : l'app place votre rotation au bon endroit.";
        corps.innerHTML = `<div class="assist-equipes">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-eq="${n}" aria-pressed="${assist.equipe === n}">Équipe ${n}</button>`).join("")}</div>${apercuAssist()}`;
        $$("[data-eq]", corps).forEach((b) => b.addEventListener("click", () => { assist.equipe = +b.dataset.eq; assist.debut = debutEquipeSQ(assist.modele, assist.equipe); rendreAssist(); }));
      } else {
        $("#assist-aide").textContent = "Touchez le jour du cycle où vous êtes aujourd'hui (regardez votre horaire de poste).";
        const idx = assist.debut ? ((jourUTC(aujourdhuiISO()) - jourUTC(assist.debut)) % assist.cycle.length + assist.cycle.length) % assist.cycle.length : -1;
        corps.innerHTML = `<div class="assist-cycle">${assist.cycle.map((q, i) => `<button type="button" class="q q-${q}" data-i="${i}" aria-pressed="${i === idx}" aria-label="Jour ${i + 1} : ${QUARTS[q].nom}">${q}<small>${i + 1}</small></button>`).join("")}</div>${apercuAssist()}`;
        $$("[data-i]", corps).forEach((b) => b.addEventListener("click", () => { assist.debut = isoDe(jourUTC(aujourdhuiISO()) - +b.dataset.i); rendreAssist(); }));
      }
      $("#assist-suivant").textContent = "Suivant";
    } else if (e === 3) {
      $("#assist-titre").textContent = "Vos heures";
      if (assist.hybride) {
        $("#assist-aide").textContent = "Les heures de l'horaire H1 sont calculées automatiquement.";
        corps.innerHTML = `<label class="interrupteur" for="assist-auto"><span class="interrupteur-txt"><b>Poste autoroutier</b><small>Quarts décalés de 30 minutes (6 h 30, 14 h 30, 18 h 30, 22 h 30)</small></span><input type="checkbox" id="assist-auto" role="switch" ${assist.autoroute ? "checked" : ""}><span class="interrupteur-piste" aria-hidden="true"></span></label>
          <p class="assist-aide">${assist.autoroute ? "Semaine : 6 h 30-15 h 30, 14 h 30-23 h 30, 22 h 30-7 h 30 · Fin de semaine : 6 h 30-18 h 30, 18 h 30-6 h 30" : "Semaine : 7 h-16 h, 15 h-0 h, 23 h-8 h · Fin de semaine : 7 h-19 h, 19 h-7 h"}</p>`;
        $("#assist-auto").addEventListener("change", (ev) => { assist.autoroute = ev.target.checked; rendreAssist(); });
      } else {
        $("#assist-aide").textContent = "Vérifiez les heures de vos quarts. Elles servent aux rappels et à la paie.";
        const codes = ["J", "S", "N"].filter((k) => assist.cycle.includes(k));
        corps.innerHTML = `<div class="assist-heures">${codes.map((k) => `<div class="ligne"><span><i class="q q-${k}"></i>${QUARTS[k].nom}</span>
          <input type="time" data-h="${k}" data-pos="0" value="${esc(assist.heures[k][0])}" aria-label="${QUARTS[k].nom} : début">
          <input type="time" data-h="${k}" data-pos="1" value="${esc(assist.heures[k][1])}" aria-label="${QUARTS[k].nom} : fin"></div>`).join("")}</div>`;
        $$("[data-h]", corps).forEach((inp) => inp.addEventListener("change", () => { assist.heures[inp.dataset.h][+inp.dataset.pos] = inp.value; }));
      }
      $("#assist-suivant").textContent = "Enregistrer mon horaire";
    } else {
      $("#assist-titre").textContent = "Votre horaire est prêt 🎉";
      $("#assist-aide").textContent = "Votre quart du jour s'affiche maintenant sur l'accueil, et la paie est calculée selon votre rotation.";
      const notifOk = "Notification" in window && Notification.permission === "granted";
      corps.innerHTML = `${apercuAssist()}${notifOk ? "" : `<div class="assist-notif"><b>Recevez un rappel avant chaque quart</b><p class="assist-aide">Activez les notifications sur cet appareil. Sur iPhone, ajoutez d'abord l'app à l'écran d'accueil (menu du compte › Installer l'app).</p><button type="button" class="btn-ok" id="assist-notif">Activer les rappels</button></div>`}`;
      if ($("#assist-notif")) $("#assist-notif").addEventListener("click", async () => {
        try { await basculerNotifications(); } catch { /* message déjà affiché */ }
        const sel = $("#rg-rappel-quart");
        if (sel && !sel.value) { sel.value = "60"; sel.dispatchEvent(new Event("change")); }
      });
      $("#assist-suivant").textContent = "Voir mon horaire";
    }
  }
  function ouvrirAssist() {
    if (!etat.profil || etat.profil.statut !== "approuve") return;
    chargerModelesAdmin().catch(() => {}).finally(() => {
      Object.assign(assist, { etape: 1, modele: null, cycle: null, debut: null, heures: null, hybride: false, autoroute: false, equipe: 2 });
      if (estSQ()) choisirModeleAssist("SQ-H1");
      rendreAssist();
      $("#assist-voile").hidden = false;
    });
  }
  function fermerAssist(silence) {
    $("#assist-voile").hidden = true;
    try { localStorage.setItem("pm-assistant-vu", aujourdhuiISO()); } catch { /* facultatif */ }
    if (!silence && !hr.config) toast("Vous pourrez configurer votre horaire en tout temps à partir de l'accueil");
  }
  $("#assist-fermer").addEventListener("click", () => fermerAssist());
  $("#assist-voile").addEventListener("click", (ev) => { if (ev.target.id === "assist-voile") fermerAssist(); });
  $("#assist-retour").addEventListener("click", () => { assist.etape = Math.max(1, assist.etape - 1); rendreAssist(); });
  $("#assist-suivant").addEventListener("click", async () => {
    if (assist.etape < 3) { assist.etape++; return rendreAssist(); }
    if (assist.etape === 4) { fermerAssist(true); afficherVue("horaire"); return; }
    const b = $("#assist-suivant"); b.disabled = true;
    const ancien = hr.config;
    hr.config = { cycle: assist.cycle, debut: assist.debut, heures: assist.heures, modele: assist.modele, hybride: assist.hybride,
      ...(assist.hybride && assist.autoroute ? { autoroute: true } : {}), ...(MODELES_SQ[assist.modele] && MODELES_SQ[assist.modele].debut ? { equipe: assist.equipe } : {}) };
    try {
      await sauverHoraire();
      assist.etape = 4; rendreAssist();
      try { rendreHoraire(); } catch { /* vue pas encore affichée */ }
      try { if (document.body.dataset.vue === "accueil") afficherVue("accueil"); } catch { /* facultatif */ }
    } catch (e) { hr.config = ancien; toast(traduireErreur(e)); }
    b.disabled = false;
  });

  // Exceptions sur une journée
  function ouvrirJour(iso) {
    hr.jourChoisi = iso;
    hr.ajoutRapide = false;
    { const d = $("#hr-rapide"); if (d) d.hidden = true; }
    try { rendreEnPlus(iso); } catch (e) { console.warn(e); }
    const q = quartDu(iso);
    const lecture = !!hr.vue;
    $$(".hr-edition").forEach((el) => (el.hidden = lecture));
    $("#hr-jour-lecture").hidden = !lecture;
    if (lecture) {
      $("#hr-jour-lecture").innerHTML = `<span class="chip-grand q q-${esc(q.code || "C")}">${esc(q.code ? QUARTS[q.code].nom : "—")}</span>
        ${heuresJour(q.code, iso) ? `<span class="ref">${esc(heuresDe(q.code, undefined, iso))}</span>` : ""}
        ${q.note ? `<p>${esc(q.note)}</p>` : ""}`;
    }
    $("#hr-jour-titre").textContent = new Date(iso + "T12:00:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    $("#hr-jour-prevu").textContent = `Selon la rotation : ${q.prevu ? QUARTS[q.prevu].nom + (heuresDe(q.prevu) && q.prevu !== "C" ? " (" + heuresDe(q.prevu) + ")" : "") : "—"}`;
    $("#hr-jour-choix").innerHTML = Object.entries(QUARTS).map(([k, v]) => `<button type="button" class="q q-${k}" data-q="${k}" aria-pressed="${String(q.code === k)}">${k} · ${esc(v.nom)}</button>`).join("");
    $$("#hr-jour-choix button").forEach((b) => b.addEventListener("click", () => $$("#hr-jour-choix button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))));
    $("#hr-jour-note").value = q.note || "";
    hr.motifInitial = (((cibleEdition().exceptions || {})[iso]) || {}).motif || "";
    $("#hr-periode").checked = !(((cibleEdition().exceptions || {})[iso]) || {}).motif; $("#hr-periode-extra").checked = false; $("#hr-periode-extra").disabled = !$("#hr-periode").checked;
    const ex = (cibleEdition().exceptions || {})[iso] || {};
    $("#hr-jour-debut").value = ex.debut || ""; $("#hr-jour-fin").value = ex.fin || "";
    $$("#hr-ts-champs input").forEach((i) => (i.value = (ex.ts && ex.ts[i.dataset.ts]) || ""));
    $("#hr-jour-ts").open = !!(ex.ts && Object.values(ex.ts).some(Boolean));
    $("#hr-jour-maj").value = String(+ex.maj || 1.5);
    $("#hr-jour-pris").value = ex.pris === "banque" ? "banque" : "paie";
    $("#hr-jour-comme").value = commeTS(ex, "agent");
    majChampsComme();
    remplirBlocTS("tsp", ex.tsp); remplirBlocTS("tspa", ex.tspAvant);
    $("#hr-jour-rappel").value = ex.rappel && RAPPELS_TS[ex.rappel] ? ex.rappel : "";
    $("#hr-repasnp").checked = !!ex.repasNP; $("#hr-gaind").checked = !!ex.gainD;
    $("#hr-remplace").value = ex.remplace && EMPLOIS_SQ[ex.remplace] ? ex.remplace : "";
    { const d = cibleEdition() === hr && designationDu(iso); const a = $("#hr-remplace-desig"); if (a) { a.hidden = !d; a.textContent = d ? `Désignation en cours (Réglages) : ${EMPLOIS_SQ[d].nom}. Elle s'applique déjà à cette journée si elle est travaillée.` : ""; } }
    $("#hr-dispo-actif").checked = !!(ex.dispo && +ex.dispo.h > 0);
    $("#hr-dispo-type").value = (ex.dispo && ex.dispo.type) || "domicile"; $("#hr-dispo-h").value = ex.dispo ? ex.dispo.h : "";
    $("#hr-jour-retirer").hidden = !q.exception;
    $("#hr-jour-offrir").hidden = !ECHANGES_OFFERTS || lecture || hr.cible === "conjoint" || !["J", "S", "N", "X"].includes(q.code) || iso < aujourdhuiISO();
    $("#hr-fiche-jour").dataset.onglet = "tout"; // une seule page (plus d'onglets Quart / Temps supp.)
    hr.tsAvance = ($("#hr-tsp-actif").checked && $("#hr-tspa-actif").checked) || $("#hr-dispo-actif").checked;
    hr.tsSimpleOuvert = false; syncTsSimple();
    majChampsJour();
    $("#hr-voile").hidden = false;
    if (!lecture) setTimeout(() => visiteAutomatique("jour"), 700);
  }
  const CHAMPS_TS = [["codeGain", "Code gain"], ["gain", "Gain"], ["activite", "Activité"], ["nature", "Nature"], ["projet", "Projet"], ["psa", "PSA"], ["noDossier", "No dossier / No cours"],
    ["fonctionRemplacee", "Fonction remplacée"], ["uoImpute", "UO imputée"], ["nbreRepas", "Nbre de repas"], ["tempsRepas", "Temps de repas (hh:mm)"], ["demandePar", "Demandé par"], ["remarque", "Remarque"]];
  $("#hr-ts-champs").innerHTML = CHAMPS_TS.map(([k, l]) => `<label><span>${esc(l)}</span><input data-ts="${k}" maxlength="120" autocomplete="off"></label>`).join("");
  const typeChoisi = () => { const b = $("#hr-jour-choix button[aria-pressed='true']"); return b ? b.dataset.q : quartDu(hr.jourChoisi, cibleEdition()).prevu; };
  function majChampsJour() {
    const t = typeChoisi();
    $("#hr-jour-heures").hidden = !!hr.vue || !["J", "S", "N", "X", "F", "T", "B", "V", "H", "D", "Y", "O"].includes(t);
    const motifs = MOTIFS[t];
    $("#hr-motif-bloc").hidden = !!hr.vue || !motifs;
    if (motifs) {
      const sel = $("#hr-jour-motif"), avant = sel.dataset.type === t ? sel.value : hr.motifInitial;
      if (sel.dataset.type !== t) { sel.innerHTML = motifs.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join(""); sel.dataset.type = t; }
      if (avant && motifs.some(([k]) => k === avant)) sel.value = avant;
      const m = motifs.find(([k]) => k === sel.value);
      $("#hr-motif-aide").textContent = m ? m[2] : "";
    }
    const duree = motifs ? DUREES_MOTIF[`${t}:${$("#hr-jour-motif").value}`] : null;
    $("#hr-periode-bloc").hidden = !!hr.vue || !duree;
    $("#hr-periode-extra-bloc").hidden = !!hr.vue || !duree || `${t}:${$("#hr-jour-motif").value}` !== "E:deces-parent";
    if (duree) {
      const [n, payes] = duree, fin = isoPlus(hr.jourChoisi, n - 1);
      const txt = n >= 14 ? `${n / 7} semaines` : `${n} jours`;
      $("#hr-periode-titre").textContent = `Inscrire les ${txt} d'un coup`;
      $("#hr-periode-aide").textContent = `Du ${dateCourte(hr.jourChoisi)} au ${dateCourte(fin, true)}, congés hebdomadaires inclus (25.06)${payes < n ? ` · ${payes} jours payés, ${n - payes} sans traitement` : ""}.`;
    }
    $("#hr-tsp-bloc").hidden = $("#hr-tspa-bloc").hidden = !!hr.vue || !t || t === "X";
    // Une seule question : avant, après ou les deux (les interrupteurs restent la source des données)
    { const av = $("#hr-tspa-actif").checked, ap = $("#hr-tsp-actif").checked, q = av && ap ? "deux" : av ? "avant" : ap ? "apres" : "";
      $("#hr-quand-bloc").hidden = $("#hr-tsp-bloc").hidden;
      $$("[data-quand]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.quand === q)));
      $("#hr-quand-aucun").hidden = !q;
      if (!$("#hr-tsp-bloc").hidden) { $("#hr-tspa-bloc").hidden = !av; $("#hr-tsp-bloc").hidden = !ap; } }
    { const hq = heuresJour(t, hr.jourChoisi, cibleEdition());
      $("#hr-tspa-aide").textContent = hq ? `Avant le début de mon quart (${hq[0]}) : arrivé plus tôt ou rappelé` : "Arrivé plus tôt ou rappelé avant le début";
      $("#hr-tsp-aide").textContent = hq ? `Après la fin de mon quart (${hq[1]}) : prolongation ou rappel` : "Prolongation ou rappel après la fin"; }
    $("#hr-jour-pris-bloc").hidden = !!hr.vue || t !== "X";
    const sqEdition = estSQ() && cibleEdition() === hr;
    const prevuJour = quartDu(hr.jourChoisi, cibleEdition()).prevu;
    $("#hr-options-quart").hidden = !!hr.vue || !sqEdition || !["J", "S", "N"].includes(t);
    $("#hr-gaind-bloc").hidden = !(["J", "S", "N"].includes(t) && prevuJour === "C");
    $("#hr-dispo-bloc").hidden = !!hr.vue || !sqEdition || !t;
    $("#hr-dispo-champs").hidden = $("#hr-dispo-bloc").hidden || !$("#hr-dispo-actif").checked;
    majValeurDispo();
    // Journée complète de temps supplémentaire (X) : ses heures et son taux sont sur la même page
    $("#hr-jour-heures").dataset.tab = t === "X" ? "ts" : "quart";
    $("#hr-jour-ts").dataset.tab = t === "F" ? "quart" : "ts";
    const tsActif = t === "X" || $("#hr-tsp-actif").checked || $("#hr-tspa-actif").checked || $("#hr-dispo-actif").checked;
    $("#hr-onglet-point").hidden = !tsActif;
    const rienTs = ["#hr-dispo-bloc", "#hr-tsp-bloc", "#hr-tspa-bloc", "#hr-jour-pris-bloc", "#hr-ts-valeur"].every((q) => $(q).hidden) && t !== "X";
    $("#hr-ts-vide").hidden = !rienTs;
    $("#hr-ts-vide").textContent = rienTs ? "Choisissez d'abord le quart dans l'onglet Quart. Pour une journée complète de temps supplémentaire, choisissez X · Temps supp." : "";
    $("#hr-tsp-champs").hidden = $("#hr-tsp-bloc").hidden || !$("#hr-tsp-actif").checked;
    $("#hr-tspa-champs").hidden = $("#hr-tspa-bloc").hidden || !$("#hr-tspa-actif").checked;
    $("#hr-jour-ts").hidden = !!hr.vue || !(["X", "F"].includes(t) || !$("#hr-tsp-champs").hidden || !$("#hr-tspa-champs").hidden);
    majValeurJour();
    const prevuJ = quartDu(hr.jourChoisi, cibleEdition()).prevu;
    const h = ["B", "V", "H"].includes(t) ? heuresJour(prevuJ, hr.jourChoisi, { ...cibleEdition(), exceptions: {} }) : heuresJour(t, null, cibleEdition());
    $("#hr-jour-debut").placeholder = h ? h[0] : ""; $("#hr-jour-fin").placeholder = h ? h[1] : "";
    $("#hr-jour-defaut").textContent = h ? ` · par défaut ${h[0]} – ${h[1]}` : "";
    majTsSimple(t);
  }
  // Onglets de la fiche de la journée : Quart / Temps supp.
  function ongletJour(nom) {
    // Plus d'onglets : on reste sur la page unique et on fait défiler jusqu'au temps supplémentaire au besoin
    $("#hr-fiche-jour").dataset.onglet = "tout";
    majChampsJour();
    if (nom === "ts") {
      const c = [$("#ts-simple"), $("#hr-quand-bloc"), $("#hr-jour-pris-bloc")].find((x) => x && !x.hidden);
      if (c) setTimeout(() => c.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
    }
  }
  /* ---------- Temps supp. simplifié (fiche de la journée) ----------
     Le membre entre seulement l'heure de début et de fin. L'app compare avec les heures du quart pour savoir si c'est
     avant ou après, et si c'est en continu ou un rappel séparé. Les blocs détaillés (avant / après) restent la source
     des données : on les remplit ici, et « Plus d'options » les affiche tels quels. */
  const minutesDe = (x) => { const [a, b] = x.split(":").map(Number); return a * 60 + b; };
  const modJour = (m) => ((m % 1440) + 1440) % 1440;
  function sensTS(t, deb, fin) {
    const q = heuresJour(t, hr.jourChoisi, cibleEdition());
    if (!q) return { p: "tsp", rappel: "hors", sansQuart: true };
    const qd = $("#hr-jour-debut").value || q[0], qf = $("#hr-jour-fin").value || q[1];
    const apres = modJour(minutesDe(fin) - minutesDe(qf)), avant = modJour(minutesDe(qd) - minutesDe(deb));
    if (avant < apres) { const ecart = modJour(minutesDe(qd) - minutesDe(fin)); return { p: "tspa", rappel: ecart && ecart < 720 ? "hors" : "" }; }
    const ecart = modJour(minutesDe(deb) - minutesDe(qf)); return { p: "tsp", rappel: ecart && ecart < 720 ? "hors" : "" };
  }
  const blocTsActif = () => ($("#hr-tsp-actif").checked ? "tsp" : $("#hr-tspa-actif").checked ? "tspa" : null);
  function syncTsSimple() {
    const p = blocTsActif();
    $("#ts-s-debut").value = p ? $(`#hr-${p}-debut`).value : ""; $("#ts-s-fin").value = p ? $(`#hr-${p}-fin`).value : "";
  }
  const prisSimple = () => ($("[data-ts-pris='banque']").getAttribute("aria-checked") === "true" ? "banque" : "paie");
  function appliquerTsSimple() {
    const deb = $("#ts-s-debut").value, fin = $("#ts-s-fin").value;
    if (deb && fin && deb !== fin) {
      const s = sensTS(typeChoisi(), deb, fin), autre = s.p === "tsp" ? "tspa" : "tsp";
      $(`#hr-${s.p}-actif`).checked = true;
      $(`#hr-${s.p}-debut`).value = deb; $(`#hr-${s.p}-fin`).value = fin;
      $(`#hr-${s.p}-rappel`).value = s.rappel; $(`#hr-${s.p}-pris`).value = prisSimple();
      $(`#hr-${autre}-actif`).checked = false;
    }
    majChampsJour(); majValeurTsp();
  }
  function majTsSimple(t) {
    const possible = !hr.vue && !!t && t !== "X", simple = possible && !hr.tsAvance;
    $("#ts-simple").hidden = !simple;
    $("#ts-s-retour").hidden = !(possible && hr.tsAvance);
    $("#hr-fiche-jour").classList.toggle("ts-mode-simple", simple);
    if (!simple) return;
    const p = blocTsActif(), ouvert = !!p || hr.tsSimpleOuvert;
    $("#ts-s-ajout").hidden = ouvert; $("#ts-s-champs").hidden = !ouvert;
    const banque = p ? $(`#hr-${p}-pris`).value === "banque" : prisSimple() === "banque";
    $$("[data-ts-pris]").forEach((b) => b.setAttribute("aria-checked", String((b.dataset.tsPris === "banque") === banque)));
    const out = $("#ts-s-deduit"), deb = p && $(`#hr-${p}-debut`).value, fin = p && $(`#hr-${p}-fin`).value;
    out.hidden = !(p && deb && fin);
    if (out.hidden) return;
    const d = dureeH([deb, fin]), maj = +$(`#hr-${p}-maj`).value || 1.5, rap = $(`#hr-${p}-rappel`).value;
    const e = eqTS(d, maj, { rappel: rap, adjacent: !rap }), sansQuart = !heuresJour(t, hr.jourChoisi, cibleEdition());
    const ou = sansQuart ? "Rappel" : `${p === "tsp" ? "Après" : "Avant"} ton quart${rap ? " (rappel séparé)" : ""}`;
    const m = $(`#hr-${p}-montant`), argent = m && !m.hidden && m.querySelector("b") ? ` · ${m.querySelector("b").textContent}` : "";
    out.textContent = `✓ ${ou} · ${fmtH(d)} à ${maj === 2 ? "temps double" : "temps et demi"} · ${fmtH(e.eq)} ${banque ? "en banque" : "payées"}${e.minimum ? " (minimum garanti)" : ""}${argent}`;
  }
  $("#ts-s-ajout").addEventListener("click", () => {
    hr.tsSimpleOuvert = true;
    const q = heuresJour(typeChoisi(), hr.jourChoisi, cibleEdition());
    if (!$("#ts-s-debut").value && q) $("#ts-s-debut").value = $("#hr-jour-fin").value || q[1]; // suggestion : collé à la fin du quart
    majChampsJour();
    setTimeout(() => $("#ts-s-fin").focus(), 50);
  });
  ["#ts-s-debut", "#ts-s-fin"].forEach((q) => $(q).addEventListener("change", appliquerTsSimple));
  $$("[data-ts-pris]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-ts-pris]").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    const p = blocTsActif(); if (p) $(`#hr-${p}-pris`).value = b.dataset.tsPris;
    majValeurTsp(); majChampsJour();
  }));
  $("#ts-s-retirer").addEventListener("click", () => {
    $("#hr-tsp-actif").checked = false; $("#hr-tspa-actif").checked = false;
    $("#ts-s-debut").value = ""; $("#ts-s-fin").value = ""; hr.tsSimpleOuvert = false;
    majChampsJour();
  });
  $("#ts-s-plus").addEventListener("click", () => { hr.tsAvance = true; majChampsJour(); });
  $("#ts-s-retour").addEventListener("click", () => { hr.tsAvance = false; syncTsSimple(); majChampsJour(); });
  $$("[data-hr-onglet]").forEach((b) => b.addEventListener("click", () => ongletJour(b.dataset.hrOnglet)));
  $("#hr-jour-choix").addEventListener("click", (e) => {
    const b = e.target.closest("[data-q]");
    setTimeout(() => {
      if (b && hr.ajoutRapide) { majChampsJour(); demanderRapide(b.dataset.q); return; } // la fenêtre décide, puis on ouvre la bonne section
      if (b && b.dataset.q === "X") ongletJour("ts"); else majChampsJour();
    }, 0);
  });
  // Ajout rapide (bouton +) : remplacer le code de la journée, ou l'ajouter « en plus » (point de couleur dans la case)
  function demanderRapide(code) {
    const iso = hr.jourChoisi, actuel = quartDu(iso, hr), nom = QUARTS[code].nom;
    const choisir = (c) => $$("#hr-jour-choix button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.q === c)));
    if (code === actuel.code) { toast(`Cette journée est déjà : ${nom}`); return; }
    const d = $("#hr-rapide");
    $("#hr-rapide-txt").innerHTML = `Le ${esc(dateCourte(iso))} est déjà : <b>${esc(actuel.code && QUARTS[actuel.code] ? QUARTS[actuel.code].nom : "aucun quart")}</b>. Que voulez-vous faire avec <b>${esc(nom)}</b> ?`;
    // Temps supp. sur une journée travaillée : « en plus » = du TS avant ou après le quart (section simple)
    const hq = code === "X" && actuel.code && heuresJour(actuel.code, iso, hr);
    const nomActuel = actuel.code && QUARTS[actuel.code] ? QUARTS[actuel.code].nom : "";
    $("#hr-rapide-remplacer").textContent = hq ? `Journée complète de temps supp. (remplace ${nomActuel})` : `Remplacer par ${nom}`;
    $("#hr-rapide-plus").textContent = hq ? `Ajouter du temps supp. à mon quart (${nomActuel})` : `Ajouter ${nom} en plus`;
    d.hidden = false;
    const montrer = (el, champ) => { if (!el) return; el.scrollIntoView({ block: "center", behavior: "smooth" }); if (champ) try { champ.focus({ preventScroll: true }); } catch { /* facultatif */ } };
    $("#hr-rapide-remplacer").onclick = () => {
      d.hidden = true;
      if (code === "X" || MOTIFS[code]) {
        hr.ajoutRapide = false; choisir(code); majChampsJour();
        if (code === "X") montrer($("#hr-jour-heures"), $("#hr-jour-debut")); // ouvre tout de suite les heures du TS
        else montrer($("#hr-motif-bloc"), null);
        return;
      } // détails à préciser
      hr.ajoutRapide = false; choisir(code); $("#hr-jour-ok").click();
    };
    $("#hr-rapide-plus").onclick = async () => {
      d.hidden = true; hr.ajoutRapide = false; choisir(actuel.code);
      if (hq) { // ouvre directement la saisie du TS, début déjà collé à la fin du quart
        hr.tsAvance = false; hr.tsSimpleOuvert = true;
        if (!blocTsActif()) { $("#ts-s-debut").value = $("#hr-jour-fin").value || hq[1]; $("#ts-s-fin").value = ""; }
        majChampsJour(); montrer($("#ts-simple"), $("#ts-s-fin"));
        return;
      }
      const avant = hr.exceptions[iso] ? JSON.parse(JSON.stringify(hr.exceptions[iso])) : null;
      const ex = hr.exceptions[iso] || { type: actuel.prevu, note: "" };
      ex.plus = [...new Set([...(ex.plus || []), code])];
      hr.exceptions[iso] = ex;
      try { await sauverHoraire(); fermerJour(); rendreHoraire(); toast(`${nom} ajouté en plus le ${dateCourte(iso)}`); }
      catch (e) { if (avant) hr.exceptions[iso] = avant; else delete hr.exceptions[iso]; toast(traduireErreur(e)); }
    };
  }
  $("#hr-rapide-annuler").addEventListener("click", () => { $("#hr-rapide").hidden = true; const q = quartDu(hr.jourChoisi, hr); $$("#hr-jour-choix button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.q === q.code))); });
  // Retirer un élément « en plus »
  async function retirerPlus(iso, code) {
    const ex = hr.exceptions[iso]; if (!ex || !ex.plus) return;
    const avant = JSON.parse(JSON.stringify(ex));
    ex.plus = ex.plus.filter((k) => k !== code);
    if (!ex.plus.length) delete ex.plus;
    if (ex.plusInfo) { delete ex.plusInfo[code]; if (!Object.keys(ex.plusInfo).length) delete ex.plusInfo; }
    if (Object.keys(ex).every((k) => ["type", "note"].includes(k)) && !ex.note && ex.type === quartDu(iso, hr).prevu) delete hr.exceptions[iso];
    try { await sauverHoraire(); rendreHoraire(); rendreEnPlus(iso); toast(`${QUARTS[code].nom} retiré`); }
    catch (e) { hr.exceptions[iso] = avant; toast(traduireErreur(e)); }
  }
  $("#hr-jour-motif").addEventListener("change", () => { hr.motifInitial = $("#hr-jour-motif").value; majChampsJour(); });
  $("#hr-periode").addEventListener("change", () => ($("#hr-periode-extra").disabled = !$("#hr-periode").checked));
  // Valeur estimée d'une journée de temps supplémentaire (membres SQ dont la rémunération est configurée)
  function majValeurJour() {
    majValeurTsp();
    const bloc = $("#hr-ts-valeur"), tq = typeChoisi();
    const actif = !hr.vue && cibleEdition() === hr && tq === "X" && estSQ() && etat.paie && salaireSQ(etat.paie, hr.jourChoisi);
    bloc.hidden = !actif;
    if (!actif) return;
    const sal = { ...salaireSQ(etat.paie, hr.jourChoisi), tauxTS: tauxTSJour(hr.jourChoisi, commeChoisi("jour", "agent")) };
    const debut = $("#hr-jour-debut").value || $("#hr-jour-debut").placeholder, fin = $("#hr-jour-fin").value || $("#hr-jour-fin").placeholder;
    const d = debut && fin ? dureeH([debut, fin]) : 0, maj = +$("#hr-jour-maj").value || 1.5, rap = $("#hr-jour-rappel").value;
    const t = eqTS(d, maj, { rappel: rap }), h = t.h;
    $("#hr-ts-montant").innerHTML = d || rap
      ? `<b>${dollarsTS(t.eq * sal.tauxTS)}</b><span>${fmtH(h)} × ${String(maj).replace(".", ",")}${t.repasH ? ` + repas ${fmtH(t.repasH)} (12.08)` : ""} × ${dollarsTS(sal.tauxTS)}/h${h !== d && d ? ` · ${fmtH(d)} arrondies (12.09)` : ""}</span>${t.minimum ? `<small class="tsp-ligne">Minimum garanti appliqué : ${RAPPELS_TS[rap].aide}</small>` : rap ? `<small>${RAPPELS_TS[rap].aide}</small>` : ""}<small>${$("#hr-jour-pris").value === "banque" ? `Compensé : ${fmtH(t.eq)} ajoutées à votre banque de temps` : `Payé sur la paie · en banque, ce serait ${fmtH(t.eq)}`} · estimation</small>`
      : `<span>Indiquez les heures pour voir la valeur estimée.</span>`;
  }
  ["#hr-jour-debut", "#hr-jour-fin", "#hr-jour-maj"].forEach((q) => $(q).addEventListener("input", majValeurJour));
  // Périodes de temps supplémentaire avant et après le quart (préfixes « tspa » et « tsp »)
  // « Fait comme » : visible seulement pendant une désignation de plus de 30 jours (17.04 d)
  function commeChoisi(p, defaut) { const el = $(`#hr-${p}-comme`); return el && !el.hidden && el.value ? el.value : defaut; }
  function majChampsComme() {
    const iso = hr.jourChoisi, d = cibleEdition() === hr && iso && designationPlus30(iso);
    const nom = d ? EMPLOIS_SQ[designationDu(iso)].nom.toLowerCase() : "";
    for (const p of ["tspa", "tsp", "jour"]) {
      const el = $(`#hr-${p}-comme`); if (!el) continue;
      el.hidden = !d;
      if (d) el.querySelector("option[value='sergent']").textContent = `Fait comme ${nom} (emploi remplacé, 17.04 d)`;
    }
  }
  function remplirBlocTS(p, d) {
    $(`#hr-${p}-actif`).checked = !!(d && d.debut);
    $(`#hr-${p}-debut`).value = (d && d.debut) || ""; $(`#hr-${p}-fin`).value = (d && d.fin) || "";
    $(`#hr-${p}-maj`).value = String((d && +d.maj) || 1.5);
    $(`#hr-${p}-rappel`).value = d && d.rappel === "hors" ? "hors" : "";
    $(`#hr-${p}-pris`).value = d && d.pris === "banque" ? "banque" : "paie";
    $(`#hr-${p}-comme`).value = commeTS(d, "agent"); // par défaut : mon emploi (mon salaire habituel), même pendant un prêt
  }
  function lireBlocTS(p) {
    if ($(`#hr-${p}-champs`).hidden) return null;
    const td = $(`#hr-${p}-debut`).value, tf = $(`#hr-${p}-fin`).value;
    if (!td || !tf) return false;
    return { debut: td, fin: tf, ...($(`#hr-${p}-maj`).value === "2" ? { maj: 2 } : {}), ...($(`#hr-${p}-pris`).value === "banque" ? { pris: "banque" } : {}), ...($(`#hr-${p}-rappel`).value ? { rappel: $(`#hr-${p}-rappel`).value } : {}), ...(!$(`#hr-${p}-comme`).hidden && $(`#hr-${p}-comme`).value ? { comme: $(`#hr-${p}-comme`).value } : {}) };
  }
  ["tspa", "tsp"].forEach((p) => {
    $(`#hr-${p}-actif`).addEventListener("change", () => {
      const h = heuresJour(typeChoisi(), hr.jourChoisi, cibleEdition());
      if ($(`#hr-${p}-actif`).checked && h) { // suggestion : collé au début ou à la fin du quart
        if (p === "tsp" && !$("#hr-tsp-debut").value) $("#hr-tsp-debut").value = $("#hr-jour-fin").value || h[1];
        if (p === "tspa" && !$("#hr-tspa-fin").value) $("#hr-tspa-fin").value = $("#hr-jour-debut").value || h[0];
      }
      majChampsJour();
    });
    [`#hr-${p}-debut`, `#hr-${p}-fin`, `#hr-${p}-maj`, `#hr-${p}-pris`, `#hr-${p}-rappel`, `#hr-${p}-comme`].forEach((q) => $(q).addEventListener("input", () => majValeurBlocTS(p)));

  });
  function majValeurBlocTS(p) {
    const out = $(`#hr-${p}-montant`);
    const actif = !$(`#hr-${p}-champs`).hidden && cibleEdition() === hr && estSQ() && etat.paie && salaireSQ(etat.paie, hr.jourChoisi);
    const deb = $(`#hr-${p}-debut`).value, fin = $(`#hr-${p}-fin`).value;
    out.hidden = !actif || !deb || !fin;
    if (out.hidden) return;
    const sal0 = salaireSQ(etat.paie, hr.jourChoisi), d = dureeH([deb, fin]), maj = +$(`#hr-${p}-maj`).value || 1.5, rap = $(`#hr-${p}-rappel`).value;
    const sal = { ...sal0, tauxTS: tauxTSJour(hr.jourChoisi, commeChoisi(p, "agent")) };
    const t = eqTS(d, maj, { rappel: rap, adjacent: !rap }), h = t.h;
    out.innerHTML = `<b>${dollarsTS(t.eq * sal.tauxTS + t.indemnite)}</b><span>${fmtH(h)} × ${String(maj).replace(".", ",")}${t.repasH ? ` + repas ${fmtH(t.repasH)} (12.08)` : ""} × ${dollarsTS(sal.tauxTS)}/h${h !== d ? ` · ${fmtH(d)} arrondies (12.09)` : ""}${t.indemnite ? ` + ${dollarsTS(t.indemnite)} d'indemnité de repas` : ""}</span>${t.minimum ? `<small class="tsp-ligne">Minimum garanti appliqué : ${RAPPELS_TS[rap].aide}</small>` : ""}<small>${$(`#hr-${p}-pris`).value === "banque" ? `Compensé : ${fmtH(t.eq)} ajoutées à votre banque de temps` : `Payé sur la paie · en banque, ce serait ${fmtH(t.eq)}`} · estimation</small>`;
  }
  function choisirQuand(q) {
    const veut = { avant: [true, false], apres: [false, true], deux: [true, true], aucun: [false, false] }[q];
    [["tspa", veut[0]], ["tsp", veut[1]]].forEach(([p, v]) => { const c = $(`#hr-${p}-actif`); if (c.checked !== v) { c.checked = v; c.dispatchEvent(new Event("change")); } });
    majChampsJour();
  }
  $$("[data-quand]").forEach((b) => b.addEventListener("click", () => choisirQuand(b.dataset.quand)));
  $("#hr-quand-aucun").addEventListener("click", () => choisirQuand("aucun"));
  function majValeurTsp() { majValeurBlocTS("tsp"); majValeurBlocTS("tspa"); }
  function majValeurDispo() {
    const out = $("#hr-dispo-montant");
    const h = +$("#hr-dispo-h").value, actif = !$("#hr-dispo-champs").hidden && h > 0 && etat.paie && salaireSQ(etat.paie, hr.jourChoisi);
    out.hidden = !actif;
    if (!actif) return;
    const ratio = { domicile: 4, hebergement: 3, reguliere: 8 }[$("#hr-dispo-type").value], sal = salaireSQ(etat.paie, hr.jourChoisi);
    out.innerHTML = `<b>${dollarsTS(h / ratio * sal.tauxRegulier)}</b><span>${fmtH(h)} ÷ ${ratio} = ${fmtH(h / ratio)} au taux régulier (${dollarsTS(sal.tauxRegulier)}/h)</span><small>Si vous êtes rappelé pendant la disponibilité, les minimums de rappel ne s'appliquent pas (13.03).</small>`;
  }
  $("#hr-dispo-actif").addEventListener("change", majChampsJour);
  ["#hr-dispo-type", "#hr-dispo-h"].forEach((q) => $(q).addEventListener("input", majValeurDispo));
  $("#hr-jour-rappel").addEventListener("input", () => { if ($("#hr-jour-rappel").value === "vacances") $("#hr-jour-maj").value = "2"; majValeurJour(); });
  $("#hr-jour-pris").addEventListener("input", () => majValeurJour());
  $("#hr-jour-comme").addEventListener("input", () => majValeurJour());
  ["tsp", "tspa", "jour"].forEach((q) => $(`#hr-${q}-comme`).addEventListener("change", (e) => e.target.classList.remove("a-choisir")));
  $("#hr-jour-offrir").addEventListener("click", () => { fermerJour(); ouvrirOffre(hr.jourChoisi); });
  $("#hr-jour-fetes").addEventListener("click", () => { fermerJour(); ouvrirFetes(); });
  // « En plus ce jour-là » : un élément ajouté à la journée (cour, formation, rendez-vous…) sans remplacer le quart ou le congé
  function rendreEnPlus(iso) {
    const bloc = $("#hr-enplus"); if (!bloc) return;
    bloc.hidden = !avecEvenements();
    if (bloc.hidden) return;
    const occs = occDuJour(iso), plus = quartDu(iso, hr).plus;
    $("#hr-enplus-liste").innerHTML = plus.map((k) => `<li><button type="button" data-plus-retirer="${esc(k)}"><i class="q q-${esc(k)}"></i><span><b>${esc(QUARTS[k].nom)}</b><small>Ajouté en plus de la journée</small></span><em>Retirer</em></button></li>`).join("") + occs.map((o, i) => `<li><button type="button" data-enplus-ev="${i}"><i style="background:${esc(couleurEv(o.ev))}"></i><span><b>${esc(o.ev.titre)}</b><small>${o.ev.journee ? "Toute la journée" : `${esc(hhmm(o.debut))} – ${esc(hhmm(o.fin))}`}${o.ev.lieu ? " · " + esc(o.ev.lieu) : ""}</small></span><em>Modifier</em></button></li>`).join("");
    $$("[data-enplus-ev]").forEach((b) => b.addEventListener("click", () => { const o = occs[+b.dataset.enplusEv]; fermerJour(); editerEvenement(o.ev); }));
    $$("[data-plus-retirer]").forEach((b) => b.addEventListener("click", () => retirerPlus(iso, b.dataset.plusRetirer)));
    bloc.hidden = !plus.length && !occs.length; // la section paraît seulement s'il y a quelque chose ce jour-là
  }
  $$("[data-enplus]").forEach((b) => b.addEventListener("click", () => {
    const iso = hr.jourChoisi, titre = b.dataset.enplus;
    fermerJour();
    editerEvenement(null, { iso, heure: titre === "Cour" ? "09:00" : titre === "Formation" ? "08:00" : undefined });
    if (titre) $("#ev-titre").value = titre;
    setTimeout(() => { const t = $("#ev-titre"); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }, 150);
  }));
  const fermerJour = () => ($("#hr-voile").hidden = true);
  $("#hr-jour-fermer").addEventListener("click", fermerJour);
  $("#hr-voile").addEventListener("click", (e) => { if (e.target.id === "hr-voile") fermerJour(); });
  $("#hr-jour-ok").addEventListener("click", async () => {
    const iso = hr.jourChoisi, cible = cibleEdition();
    cible.exceptions = cible.exceptions || {};
    const type = typeChoisi();
    const note = $("#hr-jour-note").value.trim();
    const avecHeures = !$("#hr-jour-heures").hidden;
    const debut = avecHeures ? $("#hr-jour-debut").value : "", fin = avecHeures ? $("#hr-jour-fin").value : "";
    if ((debut && !fin) || (!debut && fin)) return toast("Indiquez l'heure de début et de fin");
    const ts = {};
    if (!$("#hr-jour-ts").hidden) $$("#hr-ts-champs input").forEach((i) => { if (i.value.trim()) ts[i.dataset.ts] = i.value.trim(); });
    const tsp = lireBlocTS("tsp"), tspAvant = lireBlocTS("tspa");
    if (tsp === false || tspAvant === false) return toast("Indiquez le début et la fin du temps supplémentaire");
    // Désignation de plus de 30 jours : le membre doit indiquer dans quel emploi le TS a été fait (17.04 d)
    const sansComme = [["tsp", tsp], ["tspa", tspAvant]].find(([q, v]) => v && !$(`#hr-${q}-comme`).hidden && !$(`#hr-${q}-comme`).value)
      || (type === "X" && !$("#hr-jour-comme").hidden && !$("#hr-jour-comme").value ? ["jour"] : null);
    if (sansComme) { const el = $(`#hr-${sansComme[0]}-comme`); el.focus(); el.classList.add("a-choisir"); return toast("Choisissez : temps supplémentaire fait comme sergent ou comme agent"); }
    const avant = cible.exceptions[iso], sauvegarde = { ...cible.exceptions };
    const options = (!$("#hr-options-quart").hidden && ($("#hr-repasnp").checked || $("#hr-remplace").value)) || (!$("#hr-dispo-champs").hidden && +$("#hr-dispo-h").value > 0);
    const plusAvant = avant && Array.isArray(avant.plus) && avant.plus.length ? avant.plus.filter((k) => k !== type) : null; // les éléments « en plus » restent
    if (type === quartDu(iso, cible).prevu && !note && !debut && !Object.keys(ts).length && !tsp && !tspAvant && !options && !(plusAvant && plusAvant.length)) delete cible.exceptions[iso];
    else cible.exceptions[iso] = { type, note, ...(plusAvant && plusAvant.length ? { plus: plusAvant } : {}),
      ...(plusAvant && plusAvant.length && avant.plusInfo ? (() => { const pi = Object.fromEntries(Object.entries(avant.plusInfo).filter(([k]) => plusAvant.includes(k))); return Object.keys(pi).length ? { plusInfo: pi } : {}; })() : {}), ...(debut ? { debut, fin } : {}), ...(Object.keys(ts).length ? { ts } : {}), ...(type === "X" && $("#hr-jour-maj").value === "2" ? { maj: 2 } : {}), ...(type === "X" && $("#hr-jour-pris").value === "banque" ? { pris: "banque" } : {}), ...(type === "X" && !$("#hr-jour-comme").hidden && $("#hr-jour-comme").value ? { comme: $("#hr-jour-comme").value } : {}), ...(tsp ? { tsp } : {}), ...(tspAvant ? { tspAvant } : {}), ...(MOTIFS[type] ? { motif: $("#hr-jour-motif").value } : {}),
      ...(type === "X" && $("#hr-jour-rappel").value ? { rappel: $("#hr-jour-rappel").value } : {}),
      ...(!$("#hr-options-quart").hidden && $("#hr-repasnp").checked ? { repasNP: true } : {}),
      ...(!$("#hr-options-quart").hidden && !$("#hr-gaind-bloc").hidden && $("#hr-gaind").checked ? { gainD: true } : {}),
      ...(!$("#hr-options-quart").hidden && $("#hr-remplace").value ? { remplace: $("#hr-remplace").value } : {}),
      ...(!$("#hr-dispo-champs").hidden && +$("#hr-dispo-h").value > 0 ? { dispo: { type: $("#hr-dispo-type").value, h: Math.min(24, +$("#hr-dispo-h").value) } } : {}) };
    // Congé de plusieurs jours : inscrire chaque journée de la période
    let nbJours = 1, sautes = 0;
    const cleMotif = MOTIFS[type] ? `${type}:${$("#hr-jour-motif").value}` : "";
    if (cleMotif && DUREES_MOTIF[cleMotif] && !$("#hr-periode-bloc").hidden && $("#hr-periode").checked) {
      const [n, payes] = DUREES_MOTIF[cleMotif];
      const extra = cleMotif === "E:deces-parent" && $("#hr-periode-extra").checked ? 2 : 0;
      for (let i = 1; i < n + extra; i++) {
        const j = isoPlus(iso, i), deja = sauvegarde[j];
        if (deja && deja.type !== type && deja.type !== "U") { sautes++; continue; } // ne pas écraser une journée déjà modifiée (TS, cour…)
        cible.exceptions[j] = i < payes ? { type, note: "", motif: $("#hr-jour-motif").value } : { type: "U", note: "", motif: "evenement" };
      }
      nbJours = n + extra;
    }
    if (cible === hr && cible.exceptions[iso]) marquerTsAVenir(iso, cible.exceptions[iso]);
    try { await sauverHoraire(); fermerJour(); rendreHoraire(); rendreTsAConfirmer(); toast(nbJours > 1 ? `${nbJours - sautes} journées inscrites à l'horaire${sautes ? ` · ${sautes} journée${sautes > 1 ? "s" : ""} déjà modifiée${sautes > 1 ? "s" : ""} laissée${sautes > 1 ? "s" : ""} telle${sautes > 1 ? "s" : ""} quelle${sautes > 1 ? "s" : ""}` : ""}` : `${QUARTS[type] ? QUARTS[type].nom : "Journée"} ajouté au ${dateCourte(iso)}`); }
    catch (e) { cible.exceptions = sauvegarde; toast(traduireErreur(e)); }
  });
  $("#hr-jour-retirer").addEventListener("click", async () => {
    const iso = hr.jourChoisi, cible = cibleEdition(), avant = cible.exceptions[iso];
    delete cible.exceptions[iso];
    try { await sauverHoraire(); fermerJour(); rendreHoraire(); toast("Retour à la rotation"); }
    catch (e) { cible.exceptions[iso] = avant; toast(traduireErreur(e)); }
  });

  // Calendrier abonné (lien webcal secret, révocable) : fonction serveur « calendrier »
  const urlCalendrier = (j) => `${C.supabaseUrl}/functions/v1/calendrier?j=${j}`;
  async function rendreAbonnement(creer) {
    const el = $("#hr-abo-contenu");
    let jeton = null;
    if (creer) {
      const { data, error } = await sb.rpc("calendrier_lien", { p_nouveau: creer === "nouveau" });
      if (error) { el.innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
      jeton = data;
    } else {
      const { data: actif } = await sb.rpc("calendrier_lien_etat");
      if (actif) { const { data } = await sb.rpc("calendrier_lien", { p_nouveau: false }); jeton = data; }
    }
    if (!jeton) {
      el.innerHTML = `<button type="button" class="btn-principal" id="hr-abo-creer" style="margin:0">Créer mon lien d'abonnement</button>`;
      $("#hr-abo-creer").addEventListener("click", () => rendreAbonnement("oui"));
      return;
    }
    const https = urlCalendrier(jeton), webcal = https.replace(/^https:/, "webcal:");
    const google = "https://calendar.google.com/calendar/r?cid=" + encodeURIComponent(webcal);
    el.innerHTML = `<div class="hr-abo-boutons">
        <a class="btn-principal" href="${esc(webcal)}" style="margin:0">Ajouter au Calendrier (iPhone, Mac, Outlook)</a>
        <a class="btn-secondaire" href="${esc(google)}" target="_blank" rel="noopener">Ajouter à Google Agenda</a>
        <button type="button" class="btn-secondaire" id="hr-abo-copier">Copier le lien</button>
      </div>
      <div class="fc-ligne"><button type="button" class="lien" id="hr-abo-nouveau">Créer un nouveau lien</button><button type="button" class="lien rouge" id="hr-abo-retirer">Désactiver le lien</button></div>`;
    $("#hr-abo-copier").addEventListener("click", () => copier(https));
    const nouv = $("#hr-abo-nouveau");
    nouv.addEventListener("click", () => {
      if (!nouv.dataset.arme) { nouv.dataset.arme = "1"; nouv.textContent = "Confirmer : l'ancien lien cessera de fonctionner"; return; }
      rendreAbonnement("nouveau").then(() => toast("Nouveau lien créé. Abonnez-vous de nouveau avec celui-ci."));
    });
    const ret = $("#hr-abo-retirer");
    ret.addEventListener("click", async () => {
      if (!ret.dataset.arme) { ret.dataset.arme = "1"; ret.textContent = "Confirmer la désactivation"; return; }
      const { error } = await sb.rpc("calendrier_lien_retirer");
      if (error) return toast(traduireErreur(error));
      toast("Lien désactivé"); rendreAbonnement(false);
    });
  }
  $("#hr-abo-btn").addEventListener("click", () => {
    const p = $("#hr-abo"), ouvrir = p.hidden;
    p.hidden = !ouvrir; $("#hr-abo-btn").setAttribute("aria-expanded", String(ouvrir));
    if (ouvrir) { rendreAbonnement(false); p.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  });

  // Export vers le calendrier du téléphone (.ics), 6 mois à partir d'aujourd'hui
  $("#hr-ics").addEventListener("click", () => {
    const n0 = jourUTC(aujourdhuiISO());
    const pad = (x) => String(x).padStart(2, "0");
    const lignes = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Police Management//Horaire//FR", "CALSCALE:GREGORIAN", "X-WR-CALNAME:Horaire Police Management"];
    const maintenant = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    for (let i = 0; i < 183; i++) {
      const iso = isoDe(n0 + i), q = quartDu(iso, hr);
      if (!q.code || q.code === "C") continue;
      const date = iso.replace(/-/g, "");
      const titre = (QUARTS[q.code] ? QUARTS[q.code].nom : q.code) + (q.note ? " — " + q.note : "");
      const h = heuresJour(q.code, iso, hr);
      lignes.push("BEGIN:VEVENT", `UID:${date}-${q.code}@police-management`, `DTSTAMP:${maintenant}`);
      if (h) {
        const fin = h[1] <= h[0] ? isoDe(n0 + i + 1).replace(/-/g, "") : date; // quart de nuit : se termine le lendemain
        lignes.push(`DTSTART:${date}T${h[0].replace(":", "")}00`, `DTEND:${fin}T${h[1].replace(":", "")}00`);
      } else {
        lignes.push(`DTSTART;VALUE=DATE:${date}`, `DTEND;VALUE=DATE:${isoDe(n0 + i + 1).replace(/-/g, "")}`);
      }
      lignes.push(`SUMMARY:${titre.replace(/[,;\\]/g, (c) => "\\" + c)}`, "END:VEVENT");
    }
    // Événements personnels des 6 prochains mois (répétitions comprises)
    const fmt = (d) => d.toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
    const echap = (t) => String(t).replace(/[,;\\]/g, (c) => "\\" + c).replace(/\n/g, "\\n");
    for (const o of occurrences(minuit(aujourdhuiISO()), minuit(isoDe(n0 + 183)))) {
      lignes.push("BEGIN:VEVENT", `UID:${o.ev.id}-${o.debut.getTime()}@police-management`, `DTSTAMP:${maintenant}`);
      if (o.ev.journee) lignes.push(`DTSTART;VALUE=DATE:${isoLoc(o.debut).replace(/-/g, "")}`, `DTEND;VALUE=DATE:${isoLoc(o.fin).replace(/-/g, "")}`);
      else lignes.push(`DTSTART:${fmt(o.debut)}`, `DTEND:${fmt(o.fin)}`);
      lignes.push(`SUMMARY:${echap(o.ev.titre)}`);
      if (o.ev.lieu) lignes.push(`LOCATION:${echap(o.ev.lieu)}`);
      if (o.ev.notes) lignes.push(`DESCRIPTION:${echap(o.ev.notes)}`);
      lignes.push("END:VEVENT");
    }
    lignes.push("END:VCALENDAR");
    const blob = new Blob([lignes.join("\r\n")], { type: "text/calendar" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "horaire-police-management.ics";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast("Fichier prêt : ouvrez-le pour l'ajouter à votre calendrier");
  });

  // Bandeau décoratif SVG aux couleurs de la saison ou de la fête (mêmes thèmes que le PDF de l'horaire du poste)
  function bandeauTheme(th, graine, W = 1200, H = 54) {
    const r = hasardPdf(graine), h = (a, b) => a + r() * (b - a), rgb = (c, o = 1) => `rgba(${c[0]},${c[1]},${c[2]},${o})`;
    const pts = (arr) => arr.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const forme = (base, x, y, sc, rot = 0) => pts(base.map(([a, b]) => [x + (a * Math.cos(rot) - b * Math.sin(rot)) * sc, y + (a * Math.sin(rot) + b * Math.cos(rot)) * sc]));
    const ERABLE = [[0, -1], [0.12, -0.62], [0.32, -0.72], [0.26, -0.32], [0.62, -0.5], [0.55, -0.32], [0.85, -0.22], [0.62, -0.02], [0.72, 0.14], [0.3, 0.1], [0.34, 0.32], [0.05, 0.22], [0.05, 0.62], [-0.05, 0.62], [-0.05, 0.22], [-0.34, 0.32], [-0.3, 0.1], [-0.72, 0.14], [-0.62, -0.02], [-0.85, -0.22], [-0.55, -0.32], [-0.62, -0.5], [-0.26, -0.32], [-0.32, -0.72], [-0.12, -0.62]];
    const etoile = (x, y, rr) => pts(Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 5, R = i % 2 ? rr * 0.42 : rr; return [x + Math.cos(a) * R, y + Math.sin(a) * R]; }));
    const coeur = (x, y, sc) => pts(Array.from({ length: 24 }, (_, i) => { const t = (i / 24) * Math.PI * 2; return [x + (16 * Math.sin(t) ** 3) / 17 * sc, y - (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17 * sc]; }));
    const flocon = (x, y, rr, o) => Array.from({ length: 6 }, (_, i) => { const a = (i * Math.PI) / 3, dx = Math.cos(a) * rr, dy = Math.sin(a) * rr; return `<line x1="${x}" y1="${y}" x2="${(x + dx).toFixed(1)}" y2="${(y + dy).toFixed(1)}"/>`; }).join("").replace(/<line/g, `<line stroke="rgba(255,255,255,${o})" stroke-width="1.2" stroke-linecap="round"`);
    let d = "";
    const zone = () => [h(W * 0.28, W - 10), h(6, H - 6)];
    for (const m of th.motifs) {
      for (let i = 0; i < 16; i++) {
        const [x, y] = zone(), o = h(0.25, 0.75);
        if (m === "flocons") d += flocon(x, y, h(3, 8), o);
        else if (m === "etoiles" || m === "feux" || m === "confettis") d += `<polygon points="${etoile(x, y, h(2, 5))}" fill="${rgb(th.accent, o)}"/>`;
        else if (m === "guirlande") { if (i < 1) for (let k = 0; k < 40; k++) { const bx = W * 0.25 + k * (W * 0.75 / 40), by = H - 10 + Math.sin(k * 0.8) * 3; d += `<circle cx="${bx.toFixed(1)}" cy="${by.toFixed(1)}" r="2.4" fill="${["#E8364E", rgb(th.accent), "#3FBF6E", "#4FA3FF"][k % 4]}"/>`; } }
        else if (m === "coeurs") d += `<polygon points="${coeur(x, y, h(4, 8))}" fill="${rgb(i % 2 ? th.accent : [255, 255, 255], o)}"/>`;
        else if (m === "petales" || m === "oeufs") d += `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${h(2, 4).toFixed(1)}" ry="${h(1.4, 2.6).toFixed(1)}" transform="rotate(${h(0, 180).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})" fill="${rgb(th.accent, o)}"/>`;
        else if (m === "erables") d += `<polygon points="${forme(ERABLE, x, y, h(5, 10), h(-0.6, 0.6))}" fill="${rgb(th.cle === "canada" ? [255, 255, 255] : [[217, 72, 28], [242, 163, 58], [192, 57, 43]][i % 3], o)}"/>`;
        else if (m === "lucioles" || m === "soleil") d += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${h(1, 2.2).toFixed(1)}" fill="${rgb([255, 226, 130], o)}"/>`;
        else if (m === "lune" || m === "chauvesouris" || m === "citrouilles") d += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${h(2, 4).toFixed(1)}" fill="${rgb(th.accent, o)}"/>`;
        else if (m === "coquelicots") d += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${h(2.5, 4.5).toFixed(1)}" fill="${rgb([214, 36, 46], 0.9)}"/><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.1" fill="#111"/>`;
        else if (m === "lys") d += `<polygon points="${etoile(x, y, h(3, 6))}" fill="rgba(255,255,255,${o})"/>`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" width="100%" height="100%"><defs><linearGradient id="gb" x1="0" x2="1"><stop offset="0" stop-color="${rgb(th.haut)}"/><stop offset="1" stop-color="${rgb(th.bas)}"/></linearGradient></defs><rect width="${W}" height="${H}" fill="url(#gb)"/>${d}</svg>`;
  }
  // Horaire de l'année : les 12 mois sur une page, à imprimer ou à enregistrer en PDF (année affichée dans le calendrier)
  // Présentation moderne : résumé en chiffres, un mois par carte, couleurs douces, congés vides, TS en rouge.
  $("#hr-annee").addEventListener("click", () => {
    const src = affichee();
    if (!src.config || !src.config.cycle || !src.config.cycle.length) return toast("Configurez d'abord votre rotation : Modifier ma rotation");
    const annee = Number((cal.date || aujourdhuiISO()).slice(0, 4));
    // [fond, texte, libellé court]
    const COUL = { J: ["#F6B93B", "#3A2600"], S: ["#7C5CDB", "#fff"], N: ["#24406E", "#fff"], V: ["#1F9D63", "#fff"], X: ["#E5384F", "#fff", "TS"], F: ["#0E8C96", "#fff"], T: ["#2F6FEB", "#fff"], M: ["#B4232F", "#fff"], O: ["#4DB6AC", "#0B2B28"], H: ["#C163D6", "#fff"], L: ["#8D6E63", "#fff"], B: ["#5C6BC0", "#fff"], E: ["#7A5548", "#fff"], P: ["#EC407A", "#fff"], D: ["#00897B", "#fff"], A: ["#E65100", "#fff"], Y: ["#546E7A", "#fff"], U: ["#9E9E9E", "#1A1A1A"] };
    const nomCode = (k) => (k === "X" ? "TS" : QUARTS[k] ? QUARTS[k].nom : k);
    const tot = {}, auj = aujourdhuiISO(), pad = (x) => String(x).padStart(2, "0");
    let mois = "", travailles = 0;
    const details = []; // TS et tout ce qui n'est pas jour / soir / nuit, pour la section « Détails »
    const duree = (d, f) => { if (!d || !f) return ""; const [a, b] = [d, f].map((h) => { const [x, y] = String(h).split(":").map(Number); return x * 60 + (y || 0); }); let n = b - a; if (n <= 0) n += 1440; return `${Math.floor(n / 60)} h${n % 60 ? " " + pad(n % 60) : ""}`; };
    for (let m = 0; m < 12; m++) {
      const premier = new Date(annee, m, 1), nb = new Date(annee, m + 1, 0).getDate();
      const decal = semaineDimanche ? premier.getDay() : (premier.getDay() + 6) % 7;
      const tm = {};
      let cases = (semaineDimanche ? ["D", "L", "M", "M", "J", "V", "S"] : ["L", "M", "M", "J", "V", "S", "D"]).map((j) => `<i class="js">${j}</i>`).join("") + "<i></i>".repeat(decal);
      for (let d = 1; d <= nb; d++) {
        const iso = `${annee}-${pad(m + 1)}-${pad(d)}`, q = quartDu(iso, src), k = q.code || "";
        const ts = k !== "X" && ((q.tsps || []).length || (q.plus || []).includes("X"));
        if (k && k !== "C") { tot[k] = (tot[k] || 0) + 1; tm[k] = (tm[k] || 0) + 1; if (["J", "S", "N", "X"].includes(k)) travailles++; }
        if (ts) { tot.X = (tot.X || 0) + 1; tm.X = (tm.X || 0) + 1; }
        const exj = (src.exceptions || {})[iso] || {};
        if (k && !["J", "S", "N", "C"].includes(k)) {
          const der = details[details.length - 1];
          if (k !== "X" && der && der.code === k && der.fin === isoPlus(iso, -1) && !der.heures) der.fin = iso;
          else details.push({ debut: iso, fin: iso, code: k, nom: k === "X" ? "TS · journée" : nomCode(k), heures: k === "X" && exj.debut ? `${exj.debut} – ${exj.fin}` : "", duree: k === "X" ? duree(exj.debut, exj.fin) : "" });
        }
        for (const t of q.tsps || []) if (t.moment !== "plus") details.push({ debut: iso, fin: iso, code: "X", nom: k === "C" ? "TS (jour de congé)" : t.moment === "avant" ? "TS avant le quart" : "TS après le quart", heures: `${t.debut} – ${t.fin}`, duree: duree(t.debut, t.fin) });
        if (k !== "X" && (q.plus || []).includes("X")) { const i = (exj.plusInfo || {}).X || {}; details.push({ debut: iso, fin: iso, code: "X", nom: k === "C" ? "TS (jour de congé)" : "TS en plus du quart", heures: i.debut ? `${i.debut} – ${i.fin}` : "", duree: duree(i.debut, i.fin) }); }
        const c = COUL[k];
        const lib = k === "C" && ts ? "TS" : c ? c[2] || k : "";
        const cc = c || (k === "C" && ts ? COUL.X : null);
        const style = cc ? `--f:${cc[0]}` : "";
        cases += `<i class="j${c || (k === "C" && ts) ? " q" : ""}${iso === auj ? " auj" : ""}"${style ? ` style="${style}"` : ""}><b>${d}</b>${lib ? `<span>${lib}</span>` : ""}${ts && k !== "C" ? `<em>TS</em>` : ""}${src === hr && estJourPaie(iso) ? `<u>$</u>` : ""}</i>`.replace('<i class="j', src === hr && estJourPaie(iso) ? '<i class="j paie' : '<i class="j');
      }
      const res = ["J", "S", "N", "X", "V"].filter((k) => tm[k]).map((k) => `<span style="--c:${COUL[k][0]}">${tm[k]}&nbsp;${k === "X" ? "TS" : k}</span>`).join("");
      mois += `<section><header><h2>${esc(premier.toLocaleDateString("fr-CA", { month: "long" }))}</h2><div class="mres">${res}</div></header><div class="g">${cases}</div></section>`;
    }
    const codes = Object.keys(COUL).filter((k) => tot[k]);
    const cartes = [["J", "Jours"], ["S", "Soirs"], ["N", "Nuits"], ["X", "TS"], ["V", "Vacances"]].filter(([k]) => tot[k])
      .map(([k, l]) => `<div class="stat" style="--c:${COUL[k][0]}"><b>${tot[k]}</b><span>${l}</span><small>${["J", "S", "N"].includes(k) && heuresDe(k, src) ? esc(heuresDe(k, src)) : "jours"}</small></div>`).join("");
    const legende = codes.map((k) => `<span><i style="--f:${COUL[k][0]}">${COUL[k][2] || k}</i>${esc(nomCode(k))}</span>`).join("")
      + `<span><i class="vide"></i>Congé</span><span><i class="vide aujl"></i>Aujourd'hui</span>${src === hr && estSQ() ? `<span><i class="paie">$</i>Jour de paie</span>` : ""}`;
    const jm = (iso) => new Date(iso + "T12:00").toLocaleDateString("fr-CA", { day: "numeric", month: "short" }).replace(".", "");
    let moisCourant = "";
    const lignesDet = details.map((d) => {
      const mo = new Date(d.debut + "T12:00").toLocaleDateString("fr-CA", { month: "long" });
      const titreMois = mo !== moisCourant ? ((moisCourant = mo), `<h3>${esc(mo)}</h3>`) : "";
      const nbj = Math.round((new Date(d.fin) - new Date(d.debut)) / 864e5) + 1;
      const quand = d.fin === d.debut ? jm(d.debut) : d.fin.slice(0, 7) === d.debut.slice(0, 7) ? `${+d.debut.slice(8)}–${jm(d.fin)}` : `${jm(d.debut)} – ${jm(d.fin)}`;
      const c = COUL[d.code] || ["#8A94A8", "#fff"];
      return `${titreMois}<div class="det" style="--f:${c[0]}"><span class="d-date">${esc(quand)}</span><span class="d-quoi">${esc(d.nom)}${d.heures ? `<small>${esc(d.heures)}</small>` : ""}</span><span class="d-val">${d.duree ? esc(d.duree) : nbj > 1 ? `${nbj} j` : "1 j"}</span></div>`;
    }).join("");
    const totTs = details.filter((d) => d.code === "X").reduce((t, d) => { const m2 = /(\d+) h(?: (\d+))?/.exec(d.duree || ""); return t + (m2 ? +m2[1] * 60 + (+m2[2] || 0) : 0); }, 0);
    const panneau = `<aside class="details"><h2>Détails</h2><p class="det-sous">Temps supplémentaire, vacances et autres journées</p>${totTs ? `<div class="det-total"><span>Total TS</span><b>${Math.floor(totTs / 60)} h${totTs % 60 ? " " + pad(totTs % 60) : ""}</b></div>` : ""}${lignesDet || `<p class="det-vide">Aucun TS ni congé particulier cette année.</p>`}</aside>`;
    const p = etat.profil || {}, qui = src === hr || !hr.vue ? esc([[p.grade, p.nom_complet].filter(Boolean).join(" "), p.matricule ? "Matricule " + p.matricule : "", p.unite, p.corps_police].filter(Boolean).join(" · ")) : esc(hr.vue && hr.vue.nom || "");
    const base = location.origin;
    const th = themePdf(aujourdhuiISO()); // la thématique du moment, comme le décor du site
    const acc = `rgb(${th.haut.join(",")})`, accVif = `rgb(${th.accent.join(",")})`;
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Horaire ${annee}</title><style>
      @font-face{font-family:O;src:url(${base}/assets/polices/pdf/Overpass-Regular.ttf)}@font-face{font-family:O;font-weight:600;src:url(${base}/assets/polices/pdf/Overpass-SemiBold.ttf)}@font-face{font-family:O;font-weight:800;src:url(${base}/assets/polices/pdf/Overpass-ExtraBold.ttf)}
      @page{size:letter landscape;margin:9mm}
      *{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      body{margin:0;padding:28px 30px;font:12.5px/1.4 O,system-ui,Segoe UI,Roboto,Arial,sans-serif;color:#0F1B33;background:#fff}
      .bande{position:relative;height:46px;border-radius:10px;overflow:hidden;margin-bottom:16px}.bande svg{position:absolute;inset:0}
      .bande span{position:absolute;left:16px;top:50%;transform:translateY(-50%);color:#fff;font-weight:800;font-size:14px;letter-spacing:.04em;text-shadow:0 1px 6px rgba(0,0,0,.35)}
      .tete{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;padding-bottom:12px;border-bottom:2px solid ${acc}}
      .marque b{color:${acc} !important}.imprimer{background:${acc} !important;border-color:${acc} !important}
      h2{color:${acc}}
      .tete h1{margin:0;font-size:30px;font-weight:800;letter-spacing:-.01em;line-height:1}.tete p{margin:6px 0 0;color:#5B6680;font-size:12.5px}
      .marque{font-size:10px;letter-spacing:.22em;color:#5B6680;text-align:right;line-height:1.3}.marque b{display:block;color:#0F1B33;font-weight:800}
      .stats{display:flex;margin:14px 0 4px;border-bottom:1px solid #E6E9F0}
      .stat{flex:1;padding:4px 16px 12px;border-left:1px solid #E6E9F0}.stat:first-child{border-left:0;padding-left:0}
      .stat b{display:block;font-size:26px;font-weight:800;line-height:1.05;font-variant-numeric:tabular-nums}
      .stat span{display:inline-block;font-size:12px;font-weight:700;padding-bottom:2px;border-bottom:3px solid var(--c)}.stat small{display:block;margin-top:3px;font-size:10.5px;color:#7A859C}
      .imprimer{margin:14px 0 4px;padding:9px 16px;font:700 12.5px O,system-ui;border:1px solid #0F1B33;border-radius:8px;background:#0F1B33;color:#fff;cursor:pointer}
      .corps{display:grid;grid-template-columns:1fr;gap:22px;margin-top:16px;align-items:start}
      @media (min-width:900px){.corps{grid-template-columns:minmax(0,1fr) 270px}}
      .mois{display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));gap:18px 22px}
      section{break-inside:avoid}
      section header{display:flex;align-items:baseline;justify-content:space-between;gap:6px;padding-bottom:5px;margin-bottom:6px;border-bottom:1px solid #E6E9F0}
      h2{margin:0;font-size:12px;font-weight:800;letter-spacing:.14em;text-transform:uppercase}
      .mres{display:flex;gap:7px;flex-wrap:wrap;justify-content:flex-end}.mres span{font-size:9.5px;font-weight:700;color:#5B6680;white-space:nowrap}.mres span::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--c);margin-right:3px;vertical-align:1px}
      .g{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
      .g i{position:relative;font-style:normal;display:flex;flex-direction:column;align-items:center;justify-content:center;height:25px;border-radius:4px;line-height:1}
      .g i.js{height:14px;font-size:9px;font-weight:700;color:#9AA3B5}
      .g i.j{color:#A3ACBD}.g i.j b{font-size:10.5px;font-weight:600}
      .g i.q{background:color-mix(in srgb,var(--f) 16%,#fff);color:#0F1B33;box-shadow:inset 0 -2px 0 var(--f)}.g i.q b{font-weight:800}
      .g i.j span{font-size:7.5px;font-weight:800;margin-top:2px;color:var(--f);letter-spacing:.02em}
      .g i.j em{position:absolute;right:-1px;top:-3px;font-style:normal;font-size:6.5px;font-weight:900;background:#E5384F;color:#fff;border-radius:2px;padding:0 2px;line-height:1.35}
      .g i.auj{outline:1.5px solid #0F1B33;outline-offset:1px}
      .g i.j.paie{outline:2px solid #138A55;outline-offset:-1px;z-index:1}
      .g i.j u{position:absolute;right:2px;bottom:1px;text-decoration:none;font-size:8px;font-weight:900;color:#138A55;line-height:1}
      .leg{display:flex;flex-wrap:wrap;gap:6px 16px;margin:18px 0 0;padding-top:10px;border-top:1px solid #E6E9F0;font-size:11px;color:#3A4660}
      .leg i{font-style:normal;display:inline-grid;place-items:center;min-width:20px;height:15px;padding:0 3px;border-radius:3px;margin-right:6px;font-size:8px;font-weight:900;vertical-align:-3px;color:var(--f);background:color-mix(in srgb,var(--f) 16%,#fff);box-shadow:inset 0 -2px 0 var(--f)}
      .leg i.vide{background:#fff;box-shadow:inset 0 0 0 1px #DDE2EC}.leg i.aujl{box-shadow:none;outline:1.5px solid #0F1B33}.leg i.paie{background:#fff;color:#138A55;box-shadow:none;outline:2px solid #138A55;outline-offset:-1px;place-items:end;padding:0 2px 1px 0;font-size:8px}
      .details h2{font-size:12px}.det-sous{margin:4px 0 8px;font-size:10.5px;color:#7A859C}
      .det-total{display:flex;justify-content:space-between;align-items:baseline;padding:8px 10px;margin-bottom:6px;border-radius:6px;background:#FDECEE;color:#B4232F;font-weight:700;font-size:11.5px}.det-total b{font-size:16px}
      .details h3{margin:10px 0 3px;font-size:9.5px;letter-spacing:.14em;text-transform:uppercase;color:#9AA3B5}
      .det{display:grid;grid-template-columns:minmax(64px,auto) 1fr auto;gap:8px;align-items:baseline;padding:5px 0 5px 8px;border-top:1px solid #F0F2F6;font-size:11.5px;border-left:3px solid var(--f)}
      .d-date{font-weight:800;white-space:nowrap}.d-quoi small{display:block;color:#7A859C;font-size:10px}.d-val{font-weight:700;color:#3A4660;font-variant-numeric:tabular-nums;white-space:nowrap}
      .det-vide{color:#7A859C;font-size:11.5px}
      .pied{margin:16px 0 0;font-size:9.5px;color:#8A94A8}
      @media print{body{padding:0}.imprimer{display:none}.bande{height:30px;margin-bottom:8px;border-radius:6px}.bande span{font-size:11px}.tete h1{font-size:24px}.stats{margin-top:8px}.stat{padding:2px 12px 8px}.stat b{font-size:20px}
        .corps{grid-template-columns:minmax(0,1fr) 200px;gap:14px;margin-top:10px}.mois{grid-template-columns:repeat(4,1fr);gap:10px 14px}
        .g i{height:18px}.g i.js{height:11px;font-size:7.5px}.g i.j b{font-size:9px}.g i.j span{font-size:6px;margin-top:1px}h2{font-size:10px}.mres span{font-size:7.5px}.mres{gap:4px}
        section header{padding-bottom:3px;margin-bottom:4px}.leg{margin-top:8px;padding-top:6px;font-size:9.5px}
        .det{font-size:9px;padding:2px 0 2px 6px;grid-template-columns:minmax(46px,auto) 1fr auto;gap:5px}.d-quoi small{font-size:8px}.details h3{margin:5px 0 2px;font-size:7.5px}.det-total{padding:4px 8px;font-size:9.5px}.det-total b{font-size:12px}.pied{margin-top:8px;font-size:8px}}
      </style></head><body>
      <div class="bande">${bandeauTheme(th, annee + th.cle)}<span>${esc(th.voeu)}</span></div>
      <header class="tete"><div><h1>Horaire ${annee}</h1><p>${qui}</p></div><div class="marque">POLICE<b>MANAGEMENT</b></div></header>
      <div class="stats">${cartes}</div>
      <button class="imprimer" onclick="print()">Imprimer ou enregistrer en PDF</button>
      <div class="corps"><div><div class="mois">${mois}</div><div class="leg">${legende}</div></div>${panneau}</div>
      <p class="pied">Police Management · Imprimé le ${esc(new Date().toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" }))} · ${travailles} journées de travail. Les journées à venir suivent votre rotation; l'horaire officiel de votre organisation fait foi.</p>
      </body></html>`;
    ouvrirDocument(html, `horaire-${annee}.html`);
  });

  /* ---------------- Aide : installation ---------------- */
  function plateformeProbable() {
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
    if (/Android/.test(ua)) return "android";
    if (/Macintosh|Mac OS X/.test(ua)) return "mac";
    return "windows";
  }
  function brancherAide(racine) {
    const choisir = (pf) => {
      $$("[data-plateforme]", racine).forEach((el) => {
        if (el.getAttribute("role") === "tab") el.setAttribute("aria-selected", String(el.dataset.plateforme === pf));
        else el.hidden = el.dataset.plateforme !== pf;
      });
    };
    $$("button[data-plateforme]", racine).forEach((b) => b.addEventListener("click", () => choisir(b.dataset.plateforme)));
    choisir(plateformeProbable());
    const btn = $("#btn-installer", racine);
    if (btn) btn.addEventListener("click", installer);
  }
  let invitationInstall = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    invitationInstall = e;
    $$(".installer-direct").forEach((el) => (el.hidden = false));
  });
  async function installer() {
    if (!invitationInstall) return;
    invitationInstall.prompt();
    await invitationInstall.userChoice;
    invitationInstall = null;
    $$(".installer-direct").forEach((el) => (el.hidden = true));
  }
  brancherAide($("#vue-aide"));
  $("#btn-aide-auth").addEventListener("click", () => {
    const cible = $("#aide-voile-contenu");
    if (!cible.childElementCount) {
      cible.innerHTML = $("#aide-contenu").innerHTML;
      brancherAide(cible);
      if (invitationInstall) $$(".installer-direct", cible).forEach((el) => (el.hidden = false));
    }
    $("#aide-voile").hidden = false;
  });
  $("#aide-fermer").addEventListener("click", () => ($("#aide-voile").hidden = true));
  $("#aide-voile").addEventListener("click", (e) => { if (e.target.id === "aide-voile") e.currentTarget.hidden = true; });
  // Mise à jour automatique : dès qu'une nouvelle version du site est publiée, l'app se recharge une fois
  if ("serviceWorker" in navigator) {
    const avaitControleur = !!navigator.serviceWorker.controller;
    let recharge = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (avaitControleur && !recharge) { recharge = true; location.reload(); }
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then((reg) => {
        reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
      })
      .catch(() => {});
  }

  /* ---------------- Avatars ---------------- */
  const cacheAvatars = new Map();
  async function urlsAvatars(chemins) {
    const manquants = [...new Set(chemins.filter((c) => c && !cacheAvatars.has(c)))];
    if (manquants.length) {
      const { data } = await sb.storage.from("avatars").createSignedUrls(manquants, 3600);
      (data || []).forEach((d) => d.signedUrl && cacheAvatars.set(d.path, d.signedUrl));
    }
    return chemins.map((c) => cacheAvatars.get(c) || null);
  }
  const initiales = (p) => (p.nom_complet || p.email || "?").split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("");
  function htmlAvatar(p, url, taille = "moyen") {
    return `<span class="avatar ${taille}">${url ? `<img src="${esc(url)}" alt="">` : esc(initiales(p))}</span>`;
  }
  // Pastille à côté d'un nom : initiales tout de suite, photo ensuite (si la personne en a une et qu'on peut la voir)
  const profilsAvatars = new Map();
  function pastille(id, nom, taille = "mini") {
    if (!id) return "";
    return `<span class="avatar ${taille}" data-av="${esc(id)}" aria-hidden="true">${esc(initiales({ nom_complet: nom || "?" }))}</span>`;
  }
  async function hydraterPastilles(racine) {
    const els = $$("[data-av]", racine || document).filter((e) => !e.dataset.avOk);
    if (!els.length) return;
    const ids = [...new Set(els.map((e) => e.dataset.av))];
    const manquants = ids.filter((i) => !profilsAvatars.has(i));
    if (manquants.length) {
      const { data } = await sb.rpc("avatars_visibles", { p_ids: manquants });
      manquants.forEach((i) => profilsAvatars.set(i, null));
      (data || []).forEach((p) => profilsAvatars.set(p.id, p));
    }
    const urls = await urlsAvatars(ids.map((i) => (profilsAvatars.get(i) || {}).avatar_path));
    const parId = new Map(ids.map((i, k) => [i, urls[k]]));
    els.forEach((e) => { e.dataset.avOk = "1"; const u = parId.get(e.dataset.av); if (u) e.innerHTML = `<img src="${esc(u)}" alt="">`; });
  }
  async function remplirAvatar(el, p) {
    const [url] = await urlsAvatars([p.avatar_path]);
    el.innerHTML = url ? `<img src="${esc(url)}" alt="">` : esc(initiales(p));
  }
  function majBarreCompte() {
    const p = etat.profil;
    $("#barre-usager").textContent = p.nom_complet || p.email;
    remplirAvatar($("#barre-avatar"), p);
  }

  // Réduit la photo à 320 px (JPEG) avant l'envoi
  function reduireImage(fichier, cote = 320) {
    return new Promise((ok, ko) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        const r = Math.min(img.width, img.height);
        c.width = c.height = cote;
        c.getContext("2d").drawImage(img, (img.width - r) / 2, (img.height - r) / 2, r, r, 0, 0, cote, cote);
        c.toBlob((b) => (b ? ok(b) : ko(new Error("Image illisible"))), "image/jpeg", 0.85);
        URL.revokeObjectURL(img.src);
      };
      img.onerror = () => ko(new Error("Ce fichier n'est pas une image lisible."));
      img.src = URL.createObjectURL(fichier);
    });
  }

  /* ---------------- Mon compte ---------------- */
  async function enregistrerProfil(avatar) {
    const p = etat.profil;
    const { error } = await sb.rpc("modifier_mon_profil", {
      p_nom: $("#mc-nom").value, p_matricule: $("#mc-matricule").value, p_grade: $("#mc-grade").value, p_corps: p.statut === "approuve" && !estAdmin() ? p.corps_police || "" : $("#mc-corps").value,
      p_unite: uniteChoisie("mc"), p_avatar: avatar === undefined ? p.avatar_path || "" : avatar,
    });
    if (error) throw error;
    etat.profil = await chargerProfil();
    majBarreCompte();
  }

  async function lienInvitation() {
    const { data, error } = await sb.rpc("mon_invitation");
    if (error) { toast(traduireErreur(error)); return null; }
    return `https://policemanagement.ca/?invitation=${data}`;
  }
  $("#mc-inv-partager").addEventListener("click", async () => {
    const url = await lienInvitation(); if (!url) return;
    const texte = "Je t'invite sur Police Management, l'outil de poche des policiers du Québec (horaire, paie, lois, carte). Ta demande d'accès sera vérifiée par l'administrateur.";
    if (navigator.share) { try { await navigator.share({ title: "Police Management", text: texte, url }); sb.rpc("noter_partage").then(() => {}, () => {}); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(`${texte} ${url}`); sb.rpc("noter_partage").then(() => {}, () => {}); toast("Lien copié. Collez-le dans un message à votre collègue."); } catch { $("#mc-inv-etat").textContent = url; }
  });
  // Accueil : partager l'app (lien d'invitation personnel) et mois gratuits gagnés
  $("#ac-parrain-partager").addEventListener("click", async () => {
    const url = await lienInvitation(); if (!url) return;
    const texte = "Je t'invite sur Police Management, l'app de poche des policiers du Québec : horaire, paie, temps supplémentaire, lois, carte. Inscris-toi avec ce lien (ta demande sera vérifiée).";
    const noter = () => sb.rpc("noter_partage").then(() => {}, () => {});
    if (navigator.share) { try { await navigator.share({ title: "Police Management", text: texte, url }); noter(); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(`${texte} ${url}`); noter(); toast("Lien copié. Collez-le dans un message à vos amis policiers."); } catch { toast(url); }
  });
  async function majParrainage() {
    const el = $("#ac-parrain-compte");
    try {
      const { data, error } = await sb.rpc("mes_mois_gratuits");
      if (error || !data) { el.hidden = true; return; }
      const { mois = 0, en_attente = 0 } = data;
      el.innerHTML = mois || en_attente ? `${mois ? `<b>${mois} mois gratuit${mois > 1 ? "s" : ""} gagné${mois > 1 ? "s" : ""}</b>` : ""}${mois && en_attente ? " · " : ""}${en_attente ? `${en_attente} collègue${en_attente > 1 ? "s" : ""} en attente d'approbation` : ""}` : "";
      el.hidden = !(mois || en_attente);
    } catch { el.hidden = true; }
  }
  $("#mc-inv-copier").addEventListener("click", async () => {
    const url = await lienInvitation(); if (!url) return;
    try { await navigator.clipboard.writeText(url); toast("Lien d'invitation copié."); } catch { $("#mc-inv-etat").textContent = url; }
  });
  async function initCompte() {
    const p = etat.profil;
    initPaieReglages();
    chargerEvenements().then(rendreMesEcheances).catch(() => {});
    $("#mc-courriel").textContent = p.email;
    $("#mc-nom").value = p.nom_complet || "";
    $("#mc-matricule").value = p.matricule || "";
    const g = $("#mc-grade");
    if (p.grade && ![...g.options].some((o) => o.value === p.grade)) g.insertAdjacentHTML("beforeend", `<option>${esc(p.grade)}</option>`);
    g.value = p.grade || "";
    const corps = $("#mc-corps");
    corps.value = [...corps.options].some((o) => o.value === p.corps_police) ? p.corps_police : (p.corps_police ? "Autre" : "");
    // un membre approuvé ne change pas lui-même de corps de police (chaque corps ne voit que le sien)
    const corpsFige = p.statut === "approuve" && !estAdmin();
    corps.disabled = corpsFige;
    let note = $("#mc-corps-note");
    if (!note) { note = document.createElement("p"); note.id = "mc-corps-note"; note.className = "aide"; corps.insertAdjacentElement("afterend", note); }
    note.textContent = corpsFige ? "Pour changer de corps de police, écrivez à l'administrateur : votre accès sera vérifié de nouveau." : "";
    note.hidden = !corpsFige;
    await majChampPoste("mc");
    const poste = $("#mc-poste");
    if (p.unite && [...poste.options].some((o) => o.value === p.unite)) poste.value = p.unite;
    else if (p.unite) { poste.value = AUTRE; $("#mc-unite").value = p.unite; }
    majChampAutre("mc");
    remplirAvatar($("#mc-avatar"), p);
    $("#mc-retirer-avatar").hidden = !p.avatar_path;
    $("#mc-confirmer-suppr").value = "";
    $("#mc-supprimer").disabled = true;
  }

  $("#form-compte").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!$("#mc-nom").value.trim()) { $("#mc-nom").focus(); return toast("Le nom est obligatoire"); }
    if ($("#mc-poste").value === AUTRE && !$("#mc-unite").value.trim()) { $("#mc-unite").focus(); return toast("Précisez votre unité ou votre poste"); }
    const btn = $("#form-compte .btn-principal");
    btn.disabled = true;
    try { await enregistrerProfil(); toast("Compte mis à jour"); }
    catch (e) { toast(traduireErreur(e)); }
    btn.disabled = false;
  });

  $("#mc-fichier").addEventListener("change", async (ev) => {
    const f = ev.target.files[0];
    ev.target.value = "";
    if (!f) return;
    if (f.size > 15 * 1024 * 1024) return toast("Photo trop lourde (15 Mo maximum)");
    toast("Envoi de la photo…");
    try {
      const blob = await reduireImage(f);
      const ancien = etat.profil.avatar_path;
      const chemin = `${etat.profil.id}/avatar-${Date.now()}.jpg`;
      const { error } = await sb.storage.from("avatars").upload(chemin, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      await enregistrerProfil(chemin);
      if (ancien) await sb.storage.from("avatars").remove([ancien]);
      remplirAvatar($("#mc-avatar"), etat.profil);
      $("#mc-retirer-avatar").hidden = false;
      toast("Photo mise à jour");
    } catch (e) { toast(traduireErreur(e)); }
  });

  $("#mc-retirer-avatar").addEventListener("click", async () => {
    const ancien = etat.profil.avatar_path;
    try {
      await enregistrerProfil("");
      if (ancien) await sb.storage.from("avatars").remove([ancien]);
      remplirAvatar($("#mc-avatar"), etat.profil);
      $("#mc-retirer-avatar").hidden = true;
      toast("Photo retirée");
    } catch (e) { toast(traduireErreur(e)); }
  });

  async function changerMotDePasse(v1, v2) {
    if (v1.length < 10) throw new Error("Le mot de passe doit contenir au moins 10 caractères.");
    if (v1 !== v2) throw new Error("Les deux mots de passe ne sont pas identiques.");
    const { error } = await sb.auth.updateUser({ password: v1 });
    if (error) throw error;
    await sb.rpc("mot_de_passe_change");
  }
  $("#form-mdp-compte").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await changerMotDePasse($("#mc-mdp").value, $("#mc-mdp2").value);
      ev.target.reset();
      toast("Mot de passe changé");
    } catch (e) { toast(traduireErreur(e)); }
  });
  $("#form-mdp-temp").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const m = $("#mt-message");
    m.hidden = true;
    try {
      await changerMotDePasse($("#mt-mdp").value, $("#mt-mdp2").value);
      ev.target.reset();
      toast("Mot de passe enregistré");
      demarrer();
    } catch (e) { m.textContent = traduireErreur(e); m.hidden = false; }
  });

  // Appel de la fonction sécurisée (Supabase Edge Function)
  async function actionCompte(corps) {
    const { data, error } = await sb.functions.invoke("admin-comptes", { body: corps });
    if (error) {
      let message = error.message;
      try { const j = await error.context.json(); if (j && j.erreur) message = j.erreur; } catch { /* message par défaut */ }
      throw new Error(message);
    }
    if (data && data.erreur) throw new Error(data.erreur);
    return data;
  }

  // Loi 25, art. 27 : portabilité — copie de tous les renseignements du membre, en JSON
  $("#mc-exporter").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    const ancien = btn.textContent;
    btn.textContent = "Préparation…";
    try {
      const { data, error } = await sb.rpc("exporter_mes_donnees");
      if (error) throw error;
      const nom = `mes-donnees-police-management-${aujourdhuiISO()}.json`;
      const fichier = new File([JSON.stringify(data, null, 2)], nom, { type: "application/json" });
      if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
        await navigator.share({ files: [fichier], title: "Mes données Police Management" }).catch(() => {});
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(fichier);
        a.download = nom;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      }
      toast("Copie de vos données prête");
    } catch (e) {
      toast(traduireErreur(e));
    } finally {
      btn.disabled = false;
      btn.textContent = ancien;
    }
  });

  $("#mc-confirmer-suppr").addEventListener("input", (e) => {
    $("#mc-supprimer").disabled = e.target.value.trim().toUpperCase() !== "SUPPRIMER";
  });
  $("#mc-supprimer").addEventListener("click", async () => {
    const btn = $("#mc-supprimer");
    btn.disabled = true;
    btn.textContent = "Suppression…";
    try {
      await actionCompte({ action: "supprimer_mon_compte" });
      await sb.auth.signOut({ scope: "local" });
      montrer("#ecran-auth");
      ongletAuth("connexion");
      messageAuth("Votre compte a été supprimé définitivement.", "ok");
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "Supprimer mon compte pour toujours";
      toast(traduireErreur(e));
    }
  });

  /* ---------------- Table des vitesses (mêmes règles que l'app Police Management iOS) ---------------- */
  const LIMITES = [10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];
  const vt = { limite: 90, vitesse: 118, zone: "normale" };
  // Frais judiciaires inclus au constat (C-25.1, r. 6, art. 1, par. 7°, indexés au 1er janvier 2026)
  function fraisJudiciaires(amende) {
    return amende <= 0 ? 0 : amende <= 10 ? 7 : amende < 50 ? 16 : amende < 100 ? 33 : amende < 150 ? 59 : amende < 300 ? 86 : amende < 600 ? 172 : amende < 1500 ? 343
      : amende <= 10000 ? Math.round(amende * 0.25) : 2500 + Math.round((amende - 10000) * 0.01);
  }
  // Moins de 18 ans (C-25.1, r. 3, art. 2, par. 6°) : null au-delà de 750 $
  const fraisMineur = (amende) => (amende <= 0 ? 0 : amende <= 10 ? 7 : amende < 50 ? 16 : amende <= 750 ? 23 : null);
  // Contribution pénale (art. 8.1 C.p.p.)
  function contributionPenale(amende) {
    return amende <= 0 ? 0 : amende <= 100 ? 28 : amende <= 300 ? 52 : amende <= 500 ? 75 : Math.round(amende * 0.25);
  }
  function calculVitesse(limite, vitesse, zone) {
    const exces = Math.max(0, vitesse - limite);
    const tarif = exces <= 20 ? 10 : exces <= 30 ? 15 : exces <= 45 ? 20 : exces <= 60 ? 25 : 30;
    const tranches = Math.floor(exces / 5);
    const amendeBase = exces > 0 ? 30 + tranches * tarif : 0;
    const gev = exces > 0 && (limite <= 60 ? exces >= 40 : limite <= 90 ? exces >= 50 : exces >= 60);
    let amende = amendeBase;
    if (gev) amende *= 2;
    if (zone !== "normale") amende *= 2;
    const pointsBase = exces <= 10 ? 0 : exces <= 20 ? 1 : exces <= 30 ? 2 : exces <= 45 ? 3 : exces <= 60 ? 5 : exces <= 80 ? 7 : exces <= 100 ? 9 : 12 + Math.floor((exces - 101) / 20) * 3;
    const points = gev ? pointsBase * 2 : pointsBase;
    const frais = fraisJudiciaires(amende);
    const contribution = contributionPenale(amende);
    return { exces, tarif, tranches, amende, gev, points, frais, contribution, total: amende + frais + contribution };
  }
  const dollars = (n) => n.toLocaleString("fr-CA") + " $";

  function initVitesse() {
    const sel = $("#vt-limite");
    if (!sel.options.length) {
      sel.innerHTML = LIMITES.map((l) => `<option value="${l}">${l} km/h</option>`).join("");
      sel.value = vt.limite;
      sel.addEventListener("change", () => { vt.limite = +sel.value; rendreVitesse(); });
      $("#vt-vitesse").addEventListener("input", (e) => { vt.vitesse = Math.max(0, Math.min(260, +e.target.value || 0)); rendreVitesse(false); });
      $$(".segmente button").forEach((b) => b.addEventListener("click", () => {
        vt.zone = b.dataset.zone;
        $$(".segmente button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
        rendreVitesse();
      }));
    }
    rendreVitesse();
  }

  function rendreVitesse(table = true) {
    const r = calculVitesse(vt.limite, vt.vitesse, vt.zone);
    const zoneTxt = vt.zone === "travaux" ? "de travaux" : "scolaire";
    $("#vt-resultat").innerHTML = r.exces <= 0
      ? `<p class="message ok">Aucun excès de vitesse.</p>`
      : `<div class="vt-carte ${r.gev ? "gev" : ""}">
          <div class="vt-chiffres">
            <div><small>Excès</small><b>${r.exces} km/h</b></div>
            <div><small>Amende</small><b class="rouge">${dollars(r.amende)}</b></div>
            <div><small>Points</small><b class="orange">${r.points}</b></div>
          </div>
          <dl class="vt-detail">
            <dt>Calcul (art. 516)</dt><dd>30 $ + ${r.tranches} × ${r.tarif} $</dd>
            ${r.gev ? `<dt>Grand excès (art. 516.1)</dt><dd>amende × 2, points × 2</dd>` : ""}
            ${vt.zone !== "normale" ? `<dt>Zone ${zoneTxt}</dt><dd>amende × 2</dd>` : ""}
            <dt>Frais judiciaires</dt><dd>${dollars(r.frais)}</dd>
            <dt>Contribution</dt><dd>${dollars(r.contribution)}</dd>
            <dt class="total">Réclamation totale</dt><dd class="total">${dollars(r.total)}</dd>
          </dl>
          ${r.gev ? `<div class="vt-gev"><b>GRAND EXCÈS DE VITESSE</b>
            <ul><li>Amende et points doublés (déjà inclus)</li><li>Suspension immédiate du permis : 7 jours</li><li>Récidive (10 ans) : suspension de 30 jours, saisie du véhicule possible, amende triplée (plus de deux GEV)</li></ul></div>` : ""}
        </div>`;
    if (!table) { surlignerLigne(); return; }
    $("#vt-table-titre").textContent = `· zone de ${vt.limite} km/h${vt.zone !== "normale" ? ", " + zoneTxt : ""}`;
    let lignes = "";
    for (let v = vt.limite + 5; v <= vt.limite + 150 && v <= 260; v += 5) {
      const x = calculVitesse(vt.limite, v, vt.zone);
      lignes += `<tr data-v="${v}" class="${x.gev ? "gev" : ""}"><td>${v}</td><td>+${x.exces}</td><td>${dollars(x.amende)}</td><td class="opt">${dollars(x.frais)}</td><td class="opt">${dollars(x.contribution)}</td><td><b>${dollars(x.total)}</b></td><td>${x.points}</td><td>${x.gev ? "GEV" : ""}</td></tr>`;
    }
    $("#vt-table").innerHTML = `<thead><tr><th>Vitesse</th><th>Excès</th><th>Amende</th><th class="opt">Frais</th><th class="opt">Contrib.</th><th>Total</th><th>Pts</th><th></th></tr></thead><tbody>${lignes}</tbody>`;
    $$("#vt-table tbody tr").forEach((tr) => tr.addEventListener("click", () => { vt.vitesse = +tr.dataset.v; $("#vt-vitesse").value = vt.vitesse; rendreVitesse(false); }));
    surlignerLigne();
  }
  function surlignerLigne() {
    $$("#vt-table tbody tr").forEach((tr) => tr.classList.toggle("choisie", +tr.dataset.v === Math.floor(vt.vitesse / 5) * 5));
  }
  /* Frais et contribution selon le montant de l'amende */
  const fr = { age: "adulte", pret: false };
  function initFrais() {
    if (!fr.pret) {
      fr.pret = true;
      $("#fr-amende").addEventListener("input", rendreFraisCalcul);
      $$("[data-fr-age]").forEach((b) => b.addEventListener("click", () => { fr.age = b.dataset.frAge; $$("[data-fr-age]").forEach((x) => x.setAttribute("aria-checked", String(x === b))); rendreFraisCalcul(); }));
      const tranches = [["10 $ ou moins", 10], ["11 $ à 49 $", 49], ["50 $ à 99 $", 99], ["100 $ à 149 $", 149], ["150 $ à 299 $", 299], ["300 $ à 599 $", 599], ["600 $ à 1 499 $", 1499], ["1 500 $ à 10 000 $", null], ["Plus de 10 000 $", null]];
      $("#fr-table-frais").innerHTML = `<thead><tr><th>Amende</th><th>18 ans et plus</th><th>Moins de 18 ans</th></tr></thead><tbody>${tranches.map(([t, a], i) => {
        const adulte = a !== null ? dollars(fraisJudiciaires(a)) : i === 7 ? "25 % de l'amende" : "2 500 $ + 1 % de l'excédent de 10 000 $";
        const mineur = i <= 1 ? dollars(fraisMineur(a)) : i <= 6 ? "23 $" + (i === 6 ? " (jusqu'à 750 $)" : "") : "—";
        return `<tr><td>${t}</td><td><b>${adulte}</b></td><td>${mineur}</td></tr>`;
      }).join("")}</tbody>`;
      $("#fr-table-contrib").innerHTML = `<thead><tr><th>Amende</th><th>Contribution pénale</th></tr></thead><tbody>
        <tr><td>100 $ ou moins</td><td><b>28 $</b></td></tr><tr><td>101 $ à 300 $</td><td><b>52 $</b></td></tr>
        <tr><td>301 $ à 500 $</td><td><b>75 $</b></td></tr><tr><td>501 $ et plus</td><td><b>25 % de l'amende</b></td></tr></tbody>`;
      const courantes = [50, 75, 100, 150, 200, 250, 300, 350, 500, 750, 1000, 1500, 2000, 3000];
      $("#fr-table-total").innerHTML = `<thead><tr><th>Amende</th><th>Frais</th><th>Contrib.</th><th>Total</th></tr></thead><tbody>${courantes.map((a) => {
        const f = fraisJudiciaires(a), c = contributionPenale(a);
        return `<tr data-fr="${a}"><td>${dollars(a)}</td><td>${dollars(f)}</td><td>${dollars(c)}</td><td><b>${dollars(a + f + c)}</b></td></tr>`;
      }).join("")}</tbody>`;
      $$("#fr-table-total tbody tr").forEach((tr) => tr.addEventListener("click", () => { $("#fr-amende").value = tr.dataset.fr; rendreFraisCalcul(); $("#fr-amende").scrollIntoView({ behavior: "smooth", block: "center" }); }));
    }
    rendreFraisCalcul();
  }
  function rendreFraisCalcul() {
    const a = Math.max(0, Math.min(100000, Math.round(+$("#fr-amende").value || 0)));
    const mineur = fr.age === "mineur";
    let f = mineur ? fraisMineur(a) : fraisJudiciaires(a);
    const c = contributionPenale(a);
    if (mineur && f === null) {
      $("#fr-resultat").innerHTML = `<p class="message">Pour une personne de moins de 18 ans, le règlement prévoit des frais seulement pour une amende de 750 $ ou moins.</p>`;
      return;
    }
    let total = a + f + c;
    $("#fr-resultat").innerHTML = a <= 0 ? `<p class="aide">Inscrivez le montant de l'amende inscrit au constat.</p>` : `<dl class="vt-detail frais-detail">
      <dt>Amende</dt><dd>${dollars(a)}</dd>
      <dt>Frais judiciaires</dt><dd>${dollars(f)}</dd>
      <dt>Contribution pénale</dt><dd>${dollars(c)}</dd>
      <dt class="total">Total à payer</dt><dd class="total">${dollars(total)}</dd></dl>
      ${mineur ? `<p class="aide">Moins de 18 ans : les frais totaux sont plafonnés à 100 $. La contribution pénale indiquée est celle de l'art. 8.1 C.p.p.; vérifiez son application au dossier.</p>` : ""}`;
    $$("#fr-table-total tbody tr").forEach((tr) => tr.classList.toggle("choisie", +tr.dataset.fr === a));
  }
  function ongletLois(nom) {
    if (nom !== "articles") compterSection("lois-" + nom);
    $$("[data-csr-onglet]").forEach((x) => x.setAttribute("aria-selected", String(x.dataset.csrOnglet === nom)));
    $("#csr-vitesse").hidden = nom !== "vitesse";
    $("#csr-articles").hidden = nom !== "articles";
    $("#csr-favoris").hidden = nom !== "favoris";
    $("#csr-frais").hidden = nom !== "frais";
    if (nom === "frais") initFrais();
    if (nom === "vitesse") initVitesse();
    if (nom === "favoris") rendreFavoris();
    $("#lois-retour").hidden = !["frais", "favoris"].includes(nom);
    $("#lois-retour").textContent = nom === "frais" ? "‹ Frais judiciaires · retour aux articles" : nom === "favoris" ? "‹ Mes favoris · retour aux articles" : "‹ Retour aux articles";
    if (etat.vue === "csr") majOngletCourant();
  }
  // Un toucher sur le bouton déjà actif (Favoris ou Frais) ramène aux articles
  $$("[data-csr-onglet]").forEach((b) => b.addEventListener("click", () => ongletLois(b.getAttribute("aria-selected") === "true" && b.classList.contains("lo-ico") ? "articles" : b.dataset.csrOnglet)));
  $("#lois-retour").addEventListener("click", () => ongletLois("articles"));

  /* ---------------- Registre des constats d'infraction ----------------
     App iPhone et iPad : fichier chiffré par iOS (Registre.swift), exclu des sauvegardes, ouvert avec Face ID.
     Site, app web et Android : chiffré dans ce navigateur (AES-GCM 256), ouvert avec Face ID ou l'empreinte
     quand le navigateur le permet (passkey + extension PRF), sinon avec un code d'au moins 6 chiffres.
     Dans les deux cas : sur l'appareil seulement, rien n'est envoyé à Supabase. */
  const pontNatifRegistre = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.registre;
  const registreWeb = (() => {
    const te = new TextEncoder(), td = new TextDecoder();
    const b64 = (u) => btoa(String.fromCharCode(...new Uint8Array(u))), deb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
    const alea = (n) => crypto.getRandomValues(new Uint8Array(n));
    const cle = (compte) => "pm-registre-web-" + compte;
    let dek = null, compteOuvert = "", cache = null, quitte = 0;
    const lireFiche = (compte) => { try { return JSON.parse(localStorage.getItem(cle(compte)) || "null"); } catch { return null; } };
    const ecrireFiche = (compte, f) => localStorage.setItem(cle(compte), JSON.stringify(f));
    const chiffrer = async (k, octets) => { const iv = alea(12); return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, octets)) }; };
    const dechiffrer = async (k, o) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: deb64(o.iv) }, k, deb64(o.ct)));
    const ITER = 600000;
    const kekCode = async (code, sel, iter) => crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: sel, iterations: iter },
      await crypto.subtle.importKey("raw", te.encode(code), "PBKDF2", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const kekPrf = async (sortie) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: te.encode("pm-registre-constats"), info: te.encode("cle") },
      await crypto.subtle.importKey("raw", sortie, "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const importerDek = (brut) => crypto.subtle.importKey("raw", brut, { name: "AES-GCM" }, true, ["encrypt", "decrypt"]);
    // Face ID / empreinte : passkey de l'appareil avec l'extension PRF (iOS 18+, Android récent); sinon code seulement
    const bioPossible = async () => {
      try {
        if (!window.PublicKeyCredential || !PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) return false;
        if (!(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return false;
        if (PublicKeyCredential.getClientCapabilities) { const c = await PublicKeyCredential.getClientCapabilities(); if (c && c["extension:prf"] === false) return false; }
        return true;
      } catch { return false; }
    };
    const prfGet = async (credId, sel) => {
      const a = await navigator.credentials.get({ publicKey: { challenge: alea(32), rpId: location.hostname, allowCredentials: [{ type: "public-key", id: deb64(credId) }], userVerification: "required", timeout: 60000, extensions: { prf: { eval: { first: sel } } } } });
      const r = a && a.getClientExtensionResults().prf;
      if (!r || !r.results || !r.results.first) throw new Error("Face ID ou l'empreinte n'est pas offert par ce navigateur.");
      return new Uint8Array(r.results.first);
    };
    const activerBio = async (compte) => {
      const sel = alea(32);
      const c = await navigator.credentials.create({ publicKey: {
        rp: { name: "Police Management", id: location.hostname }, user: { id: alea(16), name: "Historique des constats", displayName: "Historique des constats" },
        challenge: alea(32), pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], timeout: 60000,
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "preferred" },
        extensions: { prf: { eval: { first: sel } } } } });
      const ext = c.getClientExtensionResults().prf;
      if (!ext || ext.enabled === false) throw new Error("Ce navigateur ne permet pas Face ID ou l'empreinte pour l'historique.");
      const credId = b64(c.rawId);
      const sortie = ext.results && ext.results.first ? new Uint8Array(ext.results.first) : await prfGet(credId, sel);
      const f = lireFiche(compte);
      f.bio = { cred: credId, sel: b64(sel), ...(await chiffrer(await kekPrf(sortie), new Uint8Array(await crypto.subtle.exportKey("raw", dek)))) };
      ecrireFiche(compte, f);
    };
    // Fenêtre de code / Face ID
    const fenetre = (compte) => new Promise((ok, ko) => {
      const f = lireFiche(compte), creation = !f, v = $("#rw-voile");
      const etape = (nom) => { ["creer", "ouvrir", "bio"].forEach((x) => ($("#rw-" + x).hidden = x !== nom)); $("#rw-champs").hidden = nom === "bio"; };
      const fin = (err) => { v.hidden = true; v.onclick = null; $("#rw-form").onsubmit = null; $("#rw-bio-ouvrir").onclick = null; $("#rw-bio-oui").onclick = null; $("#rw-bio-non").onclick = null; $("#rw-oubli").onclick = null; err ? ko(err) : ok(true); };
      $("#rw-erreur").textContent = ""; $("#rw-code").value = ""; $("#rw-code2").value = "";
      $("#rw-titre").textContent = creation ? "Protéger votre historique" : "Déverrouiller l'historique";
      etape(creation ? "creer" : "ouvrir");
      $("#rw-code2-bloc").hidden = !creation;
      $("#rw-bio-ouvrir").hidden = !(f && f.bio);
      $("#rw-oubli").hidden = creation;
      v.hidden = false;
      setTimeout(() => (f && f.bio ? $("#rw-bio-ouvrir") : $("#rw-code")).focus(), 60);
      v.onclick = (e) => { if (e.target === v || e.target.closest("#rw-fermer")) fin(new Error("annule")); };
      const essais = () => { try { return JSON.parse(localStorage.getItem("pm-registre-essais") || '{"n":0,"t":0}'); } catch { return { n: 0, t: 0 }; } };
      $("#rw-form").onsubmit = async (e) => {
        e.preventDefault();
        const code = $("#rw-code").value.trim(), err = $("#rw-erreur");
        if (!/^\d{6,12}$/.test(code)) { err.textContent = "Le code doit avoir de 6 à 12 chiffres."; return; }
        if (creation) {
          if (code !== $("#rw-code2").value.trim()) { err.textContent = "Les deux codes ne sont pas pareils."; return; }
          if (/^(\d)\1+$/.test(code) || "0123456789012".includes(code) || "9876543210987".includes(code)) { err.textContent = "Choisissez un code moins facile à deviner."; return; }
          err.textContent = "Chiffrement…";
          const brut = alea(32), sel = alea(16);
          dek = await importerDek(brut);
          const fiche = { v: 1, code: { sel: b64(sel), iter: ITER, ...(await chiffrer(await kekCode(code, sel, ITER), brut)) }, donnees: null };
          // ancien historique du mode test (administrateur) : repris, chiffré, puis effacé du stockage en clair
          let ancien = null; try { ancien = localStorage.getItem("pm-constats-test-" + compte); } catch { /* aucun */ }
          if (ancien) fiche.donnees = await chiffrer(dek, te.encode(ancien));
          ecrireFiche(compte, fiche);
          try { localStorage.removeItem("pm-constats-test-" + compte); } catch { /* facultatif */ }
          compteOuvert = compte; cache = ancien || "[]";
          if (await bioPossible()) { err.textContent = ""; etape("bio"); $("#rw-titre").textContent = "Face ID ou empreinte ?";
            $("#rw-bio-oui").onclick = async () => { try { await activerBio(compte); toast("Face ID ou l'empreinte est activé pour l'historique."); } catch (x) { toast(String((x && x.message) || "Face ID ou l'empreinte non activé.").replace(/^Error:\s*/, "")); } fin(); };
            $("#rw-bio-non").onclick = () => fin();
          } else fin();
          return;
        }
        const es = essais();
        if (es.n >= 5 && Date.now() < es.t) { err.textContent = `Trop d'essais. Réessayez dans ${Math.ceil((es.t - Date.now()) / 1000)} s.`; return; }
        err.textContent = "Vérification…";
        try {
          const brut = await dechiffrer(await kekCode(code, deb64(f.code.sel), f.code.iter || ITER), f.code);
          dek = await importerDek(brut); compteOuvert = compte; cache = null;
          localStorage.removeItem("pm-registre-essais");
          fin();
        } catch {
          const n = es.n + 1; localStorage.setItem("pm-registre-essais", JSON.stringify({ n, t: n >= 5 ? Date.now() + Math.min(3600, 30 * 2 ** (n - 5)) * 1000 : 0 }));
          err.textContent = n >= 5 ? "Code incorrect. Attendez avant de réessayer." : "Code incorrect.";
          $("#rw-code").value = ""; $("#rw-code").focus();
        }
      };
      $("#rw-bio-ouvrir").onclick = async () => {
        try {
          const sortie = await prfGet(f.bio.cred, deb64(f.bio.sel));
          dek = await importerDek(await dechiffrer(await kekPrf(sortie), f.bio)); compteOuvert = compte; cache = null; fin();
        } catch (x) { if (x && x.name === "NotAllowedError") return; $("#rw-erreur").textContent = "Face ID ou l'empreinte n'a pas fonctionné : entrez votre code."; $("#rw-code").focus(); }
      };
      $("#rw-oubli").onclick = () => {
        if (!confirm("Sans le code, l'historique ne peut pas être ouvert : il sera effacé de cet appareil et vous en créerez un nouveau. Continuer ?")) return;
        localStorage.removeItem(cle(compte)); localStorage.removeItem("pm-registre-essais"); fin(new Error("annule")); setTimeout(() => ouvrirConstats(), 50);
      };
    });
    // Verrouillé automatiquement après 2 minutes hors de l'app
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) { quitte = Date.now(); return; }
      if (dek && quitte && Date.now() - quitte > 120000) { dek = null; cache = null; if (!$("#vue-constats").hidden) afficherVerrouConstats(); }
    });
    return { web: true, postMessage: async (m) => {
      if (m.action === "etat") return { disponible: true, deverrouille: !!dek && compteOuvert === m.compte, cree: !!lireFiche(m.compte) };
      if (m.action === "verrouiller") { dek = null; cache = null; return true; }
      if (m.action === "deverrouiller") { if (dek && compteOuvert === m.compte) return true; return fenetre(m.compte); }
      if (m.action === "lireTexte") throw new Error("non offert");
      if (!/^[0-9a-f-]{36}$/.test(m.compte || "")) throw new Error("compte invalide");
      if (!dek || compteOuvert !== m.compte) throw new Error("verrouille");
      try {
        if (m.action === "lire") { if (cache != null) return cache; const f = lireFiche(m.compte); cache = f && f.donnees ? td.decode(await dechiffrer(dek, f.donnees)) : "[]"; return cache; }
        if (m.action === "ecrire") { const f = lireFiche(m.compte); f.donnees = await chiffrer(dek, te.encode(m.donnees)); ecrireFiche(m.compte, f); cache = m.donnees; return true; }
        if (m.action === "effacer") { const f = lireFiche(m.compte); if (f) { f.donnees = null; ecrireFiche(m.compte, f); } cache = "[]"; return true; }
      } catch (x) { if (/quota/i.test(String(x && x.name))) throw new Error("Espace plein dans ce navigateur."); throw new Error("Stockage du navigateur indisponible."); }
      throw new Error("action inconnue");
    } };
  })();
  const estAdminRegistre = () => !!(etat.profil && etat.profil.role === "admin");
  const webCryptoOk = !!(window.crypto && crypto.subtle && window.isSecureContext);
  let pontRegistre = pontNatifRegistre;
  const ct = { liste: [], ouvert: false, edition: null, type: "100400", lat: null, lon: null };
  function majOngletConstats() {
    pontRegistre = pontNatifRegistre || (webCryptoOk ? registreWeb : null);
    $("#ct-avis-ios").hidden = !pontNatifRegistre; $("#ct-avis-web").hidden = !!pontNatifRegistre;
  }
  const compteRegistre = () => (etat.profil && etat.profil.id) || (etat.session && etat.session.user && etat.session.user.id) || "";
  async function appelRegistre(action, extra = {}) {
    return pontRegistre.postMessage({ action, compte: compteRegistre(), ...extra });
  }
  async function initConstats() {
    majOngletConstats();
    $("#ct-maj").hidden = !!pontRegistre;
    if (!pontRegistre) { $("#ct-verrou").hidden = true; $("#ct-registre").hidden = true; return; }
    try {
      const e = await appelRegistre("etat");
      ct.ouvert = !!(e && e.deverrouille);
      $("#ct-ouvrir").textContent = e && e.cree === false ? "Créer mon historique protégé" : "Déverrouiller";
    } catch { ct.ouvert = false; }
    if (ct.ouvert) await lireConstats(); else afficherVerrouConstats();
  }
  function afficherVerrouConstats() { ct.ouvert = false; ct.liste = []; $("#ct-verrou").hidden = false; $("#ct-registre").hidden = true; }
  async function ouvrirConstats() {
    try { await appelRegistre("deverrouiller"); ct.ouvert = true; await lireConstats(); }
    catch (e) { const m = String((e && e.message) || e); if (!/annule/.test(m)) toast(m.replace(/^Error:\s*/, "")); afficherVerrouConstats(); }
  }
  async function lireConstats() {
    try {
      const t = await appelRegistre("lire");
      const l = JSON.parse(t || "[]");
      ct.liste = Array.isArray(l) ? l : [];
      $("#ct-verrou").hidden = true; $("#ct-registre").hidden = false;
      rendreConstats();
    } catch (e) {
      if (/verrouille/.test(String(e && e.message || e))) return afficherVerrouConstats();
      toast("Lecture de l'historique impossible.");
    }
  }
  async function sauverConstats() {
    try { await appelRegistre("ecrire", { donnees: JSON.stringify(ct.liste) }); return true; }
    catch (e) {
      if (/verrouille/.test(String(e && e.message || e))) { afficherVerrouConstats(); toast("L'historique s'est verrouillé. Déverrouillez-le, puis recommencez."); return false; }
      toast("Enregistrement impossible sur cet appareil."); return false;
    }
  }
  const dateConstat = (d) => { try { return new Date(d).toLocaleString("fr-CA", { dateStyle: "medium", timeStyle: "short" }); } catch { return d; } };
  // Catégorie d'une infraction selon la partie du Code de la sécurité routière où se trouve l'article
  const CATS_CONSTAT = [
    ["vitesse", "Vitesse"], ["distraction", "Cellulaire et distractions"], ["ceinture", "Ceinture et sièges d'enfant"],
    ["signalisation", "Signalisation et feux"], ["conduite", "Conduite, dépassement et virages"], ["permis", "Permis de conduire"],
    ["immatriculation", "Immatriculation"], ["equipement", "Équipement du véhicule"], ["stationnement", "Arrêt et stationnement"],
    ["pietons", "Piétons"], ["velos", "Vélos, motos et cyclomoteurs"], ["lourds", "Véhicules lourds et transport"],
    ["accident", "Accident"], ["circulation", "Autres règles de circulation"], ["autres", "Autres infractions"],
  ];
  function categorieConstat(article) {
    const m = String(article || "").trim().replace(/^art\.?\s*/i, "").match(/^(\d+)(?:\.(\d+))?/);
    if (!m) return "autres";
    const n = +m[1] + (m[2] ? +("0." + m[2].padStart(2, "0")) : 0), entre = (a, b) => n >= a && n < b;
    if (n === 439.01 || entre(443.01, 444)) return "distraction";
    if (entre(327, 338)) return "vitesse";
    if (entre(395, 402)) return "ceinture";
    if (entre(288, 319) || entre(359, 372)) return "signalisation";
    if (entre(319, 327) || entre(338, 359) || entre(372, 380)) return "conduite";
    if (entre(60.01, 150) || entre(209.01, 210)) return "permis";
    if (entre(6, 60.01)) return "immatriculation";
    if (entre(210, 288) || entre(520, 547)) return "equipement";
    if (entre(380, 395)) return "stationnement";
    if (entre(444, 454)) return "pietons";
    if (entre(477, 493)) return "velos";
    if (entre(454, 477) || entre(519, 520)) return "lourds";
    if (entre(166, 180)) return "accident";
    if (entre(402, 444) || entre(493, 519)) return "circulation";
    return "autres";
  }
  function rendreConstats() {
    if (!articlesCsr) remplirArticlesCsr().then(rendreConstats); // texte complet des articles (une seule fois)
    const q = norm($("#ct-q").value.trim());
    $$("[data-ct-filtre]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.ctFiltre === (ct.filtre || "tous"))));
    const tries = [...ct.liste].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const nomCat = Object.fromEntries(CATS_CONSTAT);
    const parType = tries.filter((c) => !ct.filtre || ct.filtre === "tous" || (c.type || "100400") === ct.filtre);
    const liste = q ? parType.filter((c) => norm([c.numero, c.article, "art " + c.article, c.codification, "codif " + c.codification, c.infraction, c.lieu, c.narration, c.type, nomCat[categorieConstat(c.article)]].join(" ")).includes(q)) : parType;
    const texteArt = (no) => { const a = articlesCsr && articlesCsr.get(String(no)); return a ? (a.texte || "").trim() : ""; };
    $("#ct-compte").textContent = ct.liste.length ? (q || liste.length !== ct.liste.length ? `${liste.length} constat${liste.length > 1 ? "s" : ""} sur ${ct.liste.length}` : `${ct.liste.length} constat${ct.liste.length > 1 ? "s" : ""} sur cet appareil`) : "";
    // Regroupés par catégorie d'infraction (la plus fréquente en premier), du plus récent au plus ancien dans chacune
    const groupes = new Map();
    for (const c of liste) { const k = categorieConstat(c.article); if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push(c); }
    const ordre = [...groupes.keys()].sort((a, b) => groupes.get(b).length - groupes.get(a).length || CATS_CONSTAT.findIndex((x) => x[0] === a) - CATS_CONSTAT.findIndex((x) => x[0] === b));
    const carte = (c) => `
      <article class="panneau ct-item" data-ct="${esc(c.id)}">
        <button type="button" class="ct-tete" data-ct-ouvrir="${esc(c.id)}" aria-expanded="false">
          <span class="ct-num">${esc(c.numero)}</span>
          <span class="ct-art">CSR art. ${esc(c.article)}${c.codification ? `<span class="ct-sep">·</span>codif. ${esc(c.codification)}` : ""}</span><span class="ct-type-pastille ${c.type === "100391" ? "mun" : ""}">${c.type === "100391" ? "Municipal" : "National"}</span>
          <small>${esc(dateConstat(c.date))}${c.lieu ? `<span class="ct-sep">·</span>${esc(nettoyerLieu(c.lieu).slice(0, 70))}${nettoyerLieu(c.lieu).length > 70 ? "…" : ""}` : ""}</small>
        </button>
        <div class="ct-detail" hidden>
          ${c.infraction && texteLisible(c.infraction) ? `<p><b>Infraction</b><br>${esc(c.infraction)}</p>` : c.infraction ? `<p class="aide">Description de l'infraction mal lue sur la photo : touchez « Modifier » pour la corriger.</p>` : ""}
          <p><b>Code de la sécurité routière, article ${esc(c.article)}${c.codification ? `<span class="ct-sep">·</span>codification ${esc(c.codification)}` : ""}</b>${texteArt(c.article) ? `<br><span class="ct-texte-art">${esc(texteArt(c.article))}</span>` : ""}</p>
          ${c.lieu ? `<p><b>Emplacement</b><br>${esc(nettoyerLieu(c.lieu))}</p>` : ""}
          ${c.lat != null ? `<p class="aide">GPS : ${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}</p>` : ""}
          ${c.narration ? `<p><b>Narration</b></p><p class="ct-narr">${esc(c.narration)}</p>` : `<p class="aide">Aucune narration.</p>`}
          <div class="ct-actions">
            ${c.narration ? `<button type="button" class="btn-principal" data-ct-copier="${esc(c.id)}">Copier la narration</button>` : ""}
            <button type="button" class="btn-secondaire" data-ct-article="${esc(c.article)}">Voir l'article</button>
            ${c.lat != null ? `<button type="button" class="btn-secondaire" data-ct-carte="${esc(c.id)}">Sur la carte</button>` : ""}
            <button type="button" class="btn-secondaire" data-ct-modifier="${esc(c.id)}">Modifier</button>
          </div>
        </div>
      </article>`;
    $("#ct-liste").innerHTML = liste.length
      ? ordre.map((k) => `<h3 class="ct-cat"><span>${esc(nomCat[k])}</span><small>${groupes.get(k).length}</small></h3>${groupes.get(k).map(carte).join("")}`).join("")
      : `<p class="vide">${ct.liste.length ? "Aucun constat ne correspond à ce choix." : "Aucun constat. Touchez « + Nouveau » pour inscrire votre premier constat."}</p>`;
    const trouve = (id) => ct.liste.find((x) => x.id === id);
    $$("[data-ct-ouvrir]").forEach((b) => b.addEventListener("click", () => {
      const d = b.nextElementSibling, ouvrir = d.hidden;
      d.hidden = !ouvrir; b.setAttribute("aria-expanded", String(ouvrir));
    }));
    $$("[data-ct-copier]").forEach((b) => b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(trouve(b.dataset.ctCopier).narration); toast("Narration copiée."); }
      catch { toast("Copie impossible sur cet appareil."); }
    }));
    $$("[data-ct-article]").forEach((b) => b.addEventListener("click", () => ouvrirFavori("csr", b.dataset.ctArticle)));
    $$("[data-ct-modifier]").forEach((b) => b.addEventListener("click", () => editerConstat(trouve(b.dataset.ctModifier))));
    $$("[data-ct-carte]").forEach((b) => b.addEventListener("click", () => {
      const c = trouve(b.dataset.ctCarte);
      afficherVue("carte");
      setTimeout(() => etat.placer && etat.placer(c.lat, c.lon, "Constat " + c.numero, 16), 500);
    }));
    // Une seule correspondance exacte au numéro : on l'ouvre directement
    if (q && liste.length === 1 && norm(liste[0].numero) === q) { const b = $(`[data-ct-ouvrir="${CSS.escape(liste[0].id)}"]`); if (b && b.nextElementSibling.hidden) b.click(); }
  }
  /* Lecture d'une photo de constat : on garde seulement le numéro, le type, la date, l'article et le lieu.
     Tout le reste (nom, adresse, date de naissance, permis, plaque) est ignoré et n'est jamais conservé. */
  const MOIS_FR = { janvier: 1, janv: 1, fevrier: 2, fevr: 2, fev: 2, mars: 3, avril: 4, avr: 4, mai: 5, juin: 6, juillet: 7, juil: 7, aout: 8, septembre: 9, sept: 9, octobre: 10, oct: 10, novembre: 11, nov: 11, decembre: 12, dec: 12 };
  const PERSONNEL = /(naissance|\bne\b|\bnee\b|ddn|defendeur|adresse|domicile|permis|plaque|immatricul|telephone|\btel\b|courriel|nom\b|prenom|sexe|taille|yeux|proprietaire|code postal)/;
  function rangeesTexte(lignes) {
    // Regroupe les morceaux de texte d'une même rangée (même hauteur sur la photo), de haut en bas
    const tri = [...lignes].filter((l) => l && l.t && l.t.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
    const rangees = [];
    for (const l of tri) {
      const r = rangees.find((x) => Math.abs(x.y - l.y) < Math.max(0.006, (l.h || 0.01) * 0.5));
      if (r) r.morceaux.push(l); else rangees.push({ y: l.y, morceaux: [l] });
    }
    return rangees.map((r) => r.morceaux.sort((a, b) => a.x - b.x).map((m) => m.t.trim()).join("  "));
  }
  function dateValide(a, m, j) { const d = new Date(a, m - 1, j); return a >= 2000 && a <= 2100 && d.getMonth() === m - 1 && d.getDate() === j; }
  function trouverDate(t) {
    let m;
    if ((m = t.match(/\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/)) && dateValide(+m[1], +m[2], +m[3])) return [+m[1], +m[2], +m[3]];
    if ((m = t.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d\d)\b/)) && dateValide(+m[3], +m[2], +m[1])) return [+m[3], +m[2], +m[1]];
    if ((m = normIA(t).match(/\b(\d{1,2})(?:er)?\s+([a-z]{3,9})\.?\s+(20\d\d)\b/)) && MOIS_FR[m[2]] && dateValide(+m[3], MOIS_FR[m[2]], +m[1])) return [+m[3], MOIS_FR[m[2]], +m[1]];
    return null;
  }
  function trouverHeure(t) { const m = t.match(/\b([01]?\d|2[0-3])\s?[:hH]\s?([0-5]\d)\b/); return m ? [+m[1], +m[2]] : null; }
  // Texte vraiment lu (des mots), pas des signes mal reconnus comme « . Code. .. ; | = ., / « fe >) »
  function texteLisible(t) {
    const x = String(t || "").trim(); if (x.length < 10) return false;
    const lettres = (x.match(/[a-zàâçéèêëîïôûùüÿœ]/gi) || []).length, signes = x.replace(/\s/g, "").length;
    const mots = (x.match(/[a-zàâçéèêëîïôûùüÿœ]{3,}/gi) || []).length;
    return lettres / Math.max(1, signes) >= 0.8 && mots >= 4 && !/[|=<>{}\[\]«»]{1}.*[|=<>{}\[\]«»]/.test(x);
  }
  // Lieu lu sur la photo, nettoyé : chiffres égarés (« 20260000 »), étiquettes voisines (« Heure : », « Roue 20 »), signes
  // Noms d'autoroutes du Québec, pour corriger une lettre mal lue (« Tean-Lesage » → « Jean-Lesage »)
  const NOMS_ROUTES = ["Jean-Lesage", "Félix-Leclerc", "Jean-Noël-Lavoie", "Robert-Bourassa", "Henri-IV", "Robert-Cliche", "Joseph-Armand-Bombardier", "Claude-Béchard", "Guy-Lafleur", "Dufferin-Montmorency", "Duplessis", "Laurentienne", "Chomedey", "Décarie", "Bonaventure", "Métropolitaine", "Papineau", "Ville-Marie", "Côte-de-Liesse", "Notre-Dame", "Champlain", "Samuel-De Champlain", "Jacques-Cartier", "Laviolette", "Pierre-Laporte", "Hippolyte-La Fontaine", "Louis-H.-La Fontaine", "Charest", "Vachon", "René-Lévesque"];
  const distance1 = (a, b) => {
    if (a === b) return true; if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, e = 0;
    while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++e > 1) return false; if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; } }
    return e + (a.length - i) + (b.length - j) <= 1;
  };
  function corrigerNomsRoutes(t) {
    return t.replace(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ.'-]{6,}/g, (mot) => {
      const k = normIA(mot); if (NOMS_ROUTES.some((n) => normIA(n) === k)) return mot;
      const bon = NOMS_ROUTES.filter((n) => n.length >= 8 && distance1(normIA(n), k));
      return bon.length === 1 ? bon[0] : mot;
    });
  }
  function nettoyerLieu(t) {
    return corrigerNomsRoutes(String(t || "")).replace(/\s+\b(heure|route|sia|direction|unit[eé]|borne|localisation|situation|c[oô]t[ée])\b\s*(\([^)]*\))?\s*:.*$/i, "")
      .replace(/\s+\broue\b.*$/i, "").replace(/\b\d{5,}\b/g, "").replace(/[|=<>{}\[\]«»_]+/g, " ")
      .replace(/\s+([,)])/g, "$1").replace(/\(\s+/g, "(").replace(/\s{2,}/g, " ").replace(/[\s,;:.-]+$/, "").trim();
  }
  function analyserConstat(lignes, articlesConnus, codesMuni) {
    const rangees = rangeesTexte(lignes);
    const res = {};
    const n = (t) => normIA(t);
    const deux = (x) => String(x).padStart(2, "0");
    // Type : 100400 (national, BIA) ou 100391 (municipal)
    const tout = n(rangees.join(" \n "));
    if (/100\s?391|cour municipale|\bmunicipal\b/.test(tout) && !/100\s?400/.test(tout)) res.type = "100391";
    else if (/100\s?400|\bnational\b|bureau des infractions/.test(tout)) res.type = "100400";
    // Numéro du constat : sur les constats de la SQ, il suit le type (« NATIONAL 100400 2500376702 »)
    for (const r of rangees) {
      const m = r.match(/\b100\s?(?:400|391)\s*[:#-]?\s*(\d[\d\s]{6,14}\d)\b/);
      if (m) { const no = m[1].replace(/\s/g, ""); if (no.length >= 8 && no.length <= 13) { res.numero = no; break; } }
    }
    // Le gros numéro en haut, parfois lu à part de « 100400 » (police plus grande) : le plus gros chiffre de 8 à 13
    // chiffres près de la ligne du type, sinon le plus haut sur la photo (jamais un téléphone ni une ligne personnelle)
    if (!res.numero) {
      const nums = (lignes || []).filter((l) => l && l.t && !PERSONNEL.test(n(l.t)) && !/[-()]|t[ée]l|\d{3}-\d{4}/i.test(l.t))
        .map((l) => ({ l, no: (l.t.match(/\d[\d\s]{6,14}\d/) || [""])[0].replace(/\s/g, "") }))
        .filter((x) => x.no.length >= 8 && x.no.length <= 13 && !/^100(400|391)/.test(x.no) && !/^(19|20)\d\d(0[1-9]|1[0-2])\d\d$/.test(x.no));
      const type = (lignes || []).find((l) => l && /100\s?(400|391)|national|municipal/i.test(l.t || ""));
      const pres = type ? nums.filter((x) => Math.abs((x.l.y + (x.l.h || 0) / 2) - (type.y + (type.h || 0) / 2)) < Math.max(0.03, (x.l.h || 0.02) * 2)) : [];
      const choix = (pres.length ? pres : nums).sort((a, b) => (b.l.h || 0) - (a.l.h || 0) || a.l.y - b.l.y)[0];
      if (choix && (pres.length || choix.l.y < 0.35)) res.numero = choix.no;
    }
    // Sinon : près d'une étiquette, ou le plus long code chiffré plausible
    const candidat = (t) => (t.match(/\b[A-Z]{0,3}\s?\d[\d\s-]{5,18}\d\b/g) || []).map((x) => x.replace(/[\s-]/g, "")).filter((x) => x.length >= 7 && x.length <= 16 && !/^100(400|391)$/.test(x) && !/^(20\d\d)(0[1-9]|1[0-2])\d\d$/.test(x));
    for (let i = 0; i < rangees.length && !res.numero; i++) {
      const r = n(rangees[i]);
      if (/(constat|n[o°]\s*d[eu]\s*constat|numero du constat|no\s*constat|constat\s*#)/.test(r) && !PERSONNEL.test(r)) {
        const apres = rangees[i].replace(/^.*?(constat\s*(#|n[o°]|no\.?|num[ée]ro)?\s*:?)/i, "");
        const c = candidat(apres).concat(candidat(rangees[i + 1] || ""));
        if (c.length) res.numero = c[0];
      }
    }
    if (!res.numero) {
      const tous = rangees.filter((r) => !PERSONNEL.test(n(r))).flatMap(candidat).filter((x) => !/^\d{10}$/.test(x)); // pas un numéro de téléphone
      tous.sort((a, b) => b.length - a.length);
      if (tous.length) { res.numero = tous[0]; res.numeroIncertain = true; }
    }
    // Date et heure de l'infraction (jamais la date de naissance)
    for (const r of rangees) {
      const rn = n(r);
      if (/naissance|ddn|\bne le\b|\bnee le\b|echeance|expir/.test(rn)) continue;
      const d = trouverDate(r);
      if (d && !res.date) { res.date = `${d[0]}-${deux(d[1])}-${deux(d[2])}`; const h = trouverHeure(r.replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]20\d\d\b|\b20\d\d[-/.]\d{1,2}[-/.]\d{1,2}\b/, "")); if (h) res.heure = `${deux(h[0])}:${deux(h[1])}`; }
      if (!res.heure && /(heure|\bvers\b|\ba\s+\d{1,2}\s?h)/.test(rn)) { const h = trouverHeure(r); if (h) res.heure = `${deux(h[0])}:${deux(h[1])}`; }
    }
    // Article : « art. 443.1 », « article 328 », « CSR 396 »; vérifié dans le CSR de l'app quand c'est possible
    const articles = [];
    rangees.forEach((r) => {
      for (const m of r.matchAll(/\b(?:art(?:icle)?s?\.?|a\.|c\.?\s?s\.?\s?r\.?|csr)\s*:?\s*(\d{1,4}(?:\.\d{1,2})?)(?:\s*(?:al(?:inea)?\.?|para(?:graphe)?\.?|par\.)\s*\d{1,2})?/gi)) {
        const no = m[1];
        articles.push({ no, connu: !!(articlesConnus && articlesConnus.has(no)), csr: /c\.?\s?s\.?\s?r|securite routiere/i.test(r) });
      }
    });
    articles.sort((a, b) => (b.connu - a.connu) || (b.csr - a.csr));
    if (articles.length) { res.article = articles[0].no; res.articleIncertain = !articles[0].connu; }
    // Lieu de l'infraction : rangée « Endroit » d'abord (constats de la SQ), sinon « lieu », « à la hauteur de »…
    // (jamais l'adresse du défendeur, ni le code municipal)
    const etiquettesLieu = [/\bendroit\b/, /(lieu|a la hauteur|intersection|emplacement)/];
    for (const re of etiquettesLieu) {
      for (let i = 0; i < rangees.length && !res.lieu; i++) {
        const rn = n(rangees[i]);
        if (PERSONNEL.test(rn) || /code municipal|description|signification|perpetration/.test(rn) || !re.test(rn)) continue;
        let v = rangees[i].replace(/^.*?(lieu de l['’]infraction|lieu|endroit|emplacement)\s*:?\s*/i, "").replace(/\s*heure\b.*$/i, "").trim();
        if (v.length < 4 && rangees[i + 1] && !PERSONNEL.test(n(rangees[i + 1]))) v = rangees[i + 1].trim();
        if (v.length >= 4) res.lieu = v;
      }
      if (res.lieu) break;
    }
    // Lieu nettoyé : chiffres égarés (« 20260000 »), étiquettes voisines lues sur la même ligne
    if (res.lieu) { res.lieu = nettoyerLieu(res.lieu); if (res.lieu.length < 4) delete res.lieu; }
    // Borne kilométrique et direction (« Direction : O », « Borne : 90 ») ajoutées au lieu; route si aucun lieu lu
    const champ = (re) => { for (const r of rangees) { const m = n(r).match(re); if (m) return m[1]; } return null; };
    const borne = champ(/\bborne\s*:?\s*(\d{1,3}(?:[.,]\d)?)\b/), dir = champ(/\bdirection\s*:?\s*(nord|sud|est|ouest|[nseo])\b/), route = champ(/\broute\s*:?\s*(\d{1,3})\b/);
    const DIRS = { n: "nord", s: "sud", e: "est", o: "ouest" };
    const precis = [dir ? `direction ${DIRS[dir] || dir}` : "", borne ? `borne ${borne}` : ""].filter(Boolean).join(", ");
    // Codification et description de l'infraction (« Codification : 52 », « Description de l'infraction : … »)
    const codif = champ(/\bcodification\s*:?\s*(\d{1,5})\b/);
    if (codif) res.codification = codif;
    const iD = rangees.findIndex((r) => /description de l.?infraction/.test(n(r)));
    if (iD >= 0) {
      const morceaux = [rangees[iD].replace(/^.*?description de l['’]?\s?infraction\s*:?\s*/i, "")];
      for (let i = iD + 1; i < rangees.length && i <= iD + 5; i++) {
        const rn = n(rangees[i]);
        if (/date de l.?infraction|^\s*date\b|\bheure\b|\bendroit\b|\blieu\b|\bpeine\b|^\s*attestation\b|signification|montant reclame/.test(rn) || PERSONNEL.test(rn)) break;
        morceaux.push(rangees[i]);
      }
      const d = morceaux.join(" ").replace(/\s+/g, " ").replace(/^[^a-zàâçéèêëîïôûùüÿœ]+/i, "").trim();
      if (texteLisible(d)) res.description = d.slice(0, 500);
    }
    // Municipalité : « Localisation (code municipal) : 58033 » → Boucherville, si le lieu ne la nomme pas déjà
    const code = champ(/code municipal\)?\s*:?\s*(\d{5})\b/), ville = code && codesMuni && codesMuni.get(code);
    if (!res.lieu && route) res.lieu = `Route ${route}`;
    if (ville && res.lieu && !n(res.lieu).includes(n(ville))) res.lieu = `${res.lieu}, ${ville}`;
    if (ville && !res.lieu) res.lieu = ville;
    if (res.lieu && precis && !/borne/i.test(res.lieu)) res.lieu = `${res.lieu} (${precis})`;
    const muni = rangees.find((r) => /^\s*(municipalite|ville)\b/.test(n(r)) && !PERSONNEL.test(n(r)));
    if (muni) { const v = muni.replace(/^\s*(municipalit[ée]|ville)\s*:?\s*/i, "").trim(); if (v && (!res.lieu || !n(res.lieu).includes(n(v)))) res.lieu = res.lieu ? `${res.lieu}, ${v}` : v; }
    return res;
  }

  // Prépare la photo : bonne orientation, réduite à 2200 px (assez pour lire, plus léger)
  async function preparerPhoto(fichier, max = 2200) {
    const bmp = await createImageBitmap(fichier);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    return c;
  }
  // Lecture du texte, sur l'appareil : Vision d'Apple dans l'app, sinon Tesseract dans le navigateur (mode test)
  async function lireTextePhoto(canvas, natifPermis = true) {
    if (natifPermis && pontNatifRegistre) {
      const b64 = canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
      return await appelRegistre("lireTexte", { image: b64 });
    }
    if (!window.Tesseract) {
      await new Promise((ok, ko) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js"; s.onload = ok; s.onerror = () => ko(new Error("Le module de lecture n'a pas pu être chargé.")); document.head.appendChild(s); });
    }
    // Le moteur peut échouer sans rejeter sa promesse (téléchargement bloqué) : délai maximal et gestion d'erreur
    let w = null, echec;
    const erreur = new Promise((_, ko) => { echec = ko; setTimeout(() => ko(new Error("délai dépassé")), 90000); });
    try {
      w = await Promise.race([window.Tesseract.createWorker("fra", 1, { errorHandler: (e) => echec(new Error(String((e && e.message) || e))) }), erreur]);
      const { data } = await Promise.race([w.recognize(canvas), erreur]);
      return (data.lines || []).map((l) => ({ t: l.text, x: l.bbox.x0 / canvas.width, y: l.bbox.y0 / canvas.height, w: (l.bbox.x1 - l.bbox.x0) / canvas.width, h: (l.bbox.y1 - l.bbox.y0) / canvas.height }));
    } finally { if (w) w.terminate().catch(() => {}); }
  }
  function marquerAuto(id, valeur) {
    const el = $(id);
    if (!valeur || el.value.trim()) return false;
    el.value = valeur; el.classList.add("ct-auto");
    el.addEventListener("input", () => el.classList.remove("ct-auto"), { once: true });
    return true;
  }
  $("#ct-photo").addEventListener("click", () => $("#ct-photo-fichier").click());
  // Choisir une photo déjà prise (photothèque ou fichiers) : même lecture que la caméra
  $("#ct-photo-galerie-btn").addEventListener("click", () => $("#ct-photo-galerie").click());
  $("#ct-photo-galerie").addEventListener("change", (e) => {
    if (!e.target.files || !e.target.files.length) return;
    const cible = $("#ct-photo-fichier"), dt = new DataTransfer(); dt.items.add(e.target.files[0]); cible.files = dt.files; e.target.value = "";
    cible.dispatchEvent(new Event("change"));
  });
  $("#ct-photo-fichier").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const etatP = $("#ct-photo-etat"), btn = $("#ct-photo");
    btn.disabled = true; etatP.textContent = pontNatifRegistre ? "Lecture de la photo…" : "Lecture de la photo… (la première fois, le module de lecture se télécharge : quelques secondes)";
    let canvas = null, lignes = null;
    try {
      await remplirArticlesCsr();
      canvas = await preparerPhoto(f);
      lignes = await lireTextePhoto(canvas);
      let codesMuni = null;
      try { const idx = await charger("municipalites.json"); codesMuni = new Map(idx.municipalites.map((m) => [m[1], m[0]])); } catch { /* facultatif */ }
      const r = analyserConstat(lignes || [], articlesCsr, codesMuni);
      const trouves = [];
      if (marquerAuto("#ct-numero", r.numero)) trouves.push("numéro" + (r.numeroIncertain ? " (à confirmer)" : ""));
      // Seulement le numéro, l'infraction (article, codification, description) et l'emplacement : le reste est ignoré
      if (marquerAuto("#ct-article", r.article)) { majArticleConstat(); trouves.push("infraction" + (r.articleIncertain ? " (à confirmer)" : "")); }
      if (marquerAuto("#ct-codif", r.codification)) trouves.push("codification");
      if (marquerAuto("#ct-infraction", r.description)) trouves.push("description de l'infraction");
      if (marquerAuto("#ct-lieu", r.lieu)) trouves.push("emplacement");
      etatP.textContent = trouves.length ? `Lu sur l'appareil : ${trouves.join(", ")}. Vérifiez chaque champ surligné avant d'enregistrer. La photo n'a pas été conservée.` : "Aucune information reconnue. Reprenez la photo bien à plat, avec un bon éclairage, ou remplissez les champs à la main.";
    } catch (err) {
      etatP.textContent = "Lecture impossible : " + String((err && err.message) || err).replace(/^Error:\s*/, "") + ". Remplissez les champs à la main.";
    } finally {
      // On oublie la photo et le texte lu : seuls les champs du formulaire restent
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      lignes = null;
      btn.disabled = false;
    }
  });
  /* ---------------- Statistiques CSR : constats émis et annulés ou retirés, jour par jour ----------------
     L'agent photographie l'écran de ses constats émis. La photo est lue sur l'appareil puis oubliée : on ne garde que
     la date, le statut (émis / annulé ou retiré), l'article et la codification de chaque constat, avec une empreinte
     (SHA-256) du numéro pour ne pas compter deux fois le même constat. Aucun nom, plaque ni numéro en clair.
     Gardé sur cet appareil seulement. */
  const sc = { mois: null, jour: null, dernier: null, attente: null };
  const cleStats = () => "pm-stats-csr-" + compteRegistre();
  const lireStats = () => { try { const d = JSON.parse(localStorage.getItem(cleStats()) || "null"); return d && d.v === 1 ? d : { v: 1, constats: {}, ajust: {} }; } catch { return { v: 1, constats: {}, ajust: {} }; } };
  const ecrireStats = (d) => { try { localStorage.setItem(cleStats(), JSON.stringify(d)); return true; } catch { toast("Enregistrement impossible sur cet appareil."); return false; } };
  async function empreinte(t) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pm-stats|" + t)); return [...new Uint8Array(h)].slice(0, 10).map((b) => b.toString(16).padStart(2, "0")).join(""); }
  // « 35 52COVR », « 326.1 14COVR » (lu parfois « 52C0VR », « 52 COVR ») : article, puis codification
  const RE_CODE_INF = /(?:^|\s)(\d{1,3}(?:[.,]\d{1,2})?)\s+(\d{1,3})\s?[CG][O0Q][A-Z0]{0,4}\b/i;
  const RE_CODIF_SEULE = /^(\d{1,3})\s?[CG][O0Q][A-Z0]{0,4}$/i;
  function analyserStatsCsr(lignes) {
    // Lecture par colonnes : sur une photo d'écran prise de biais (perspective), les rangées ne sont pas des droites,
    // mais l'ordre de haut en bas est le même dans chaque colonne. On apparie donc chaque colonne dans l'ordre.
    const obs = (lignes || []).filter((l) => l && l.t && l.t.trim()).map((l) => ({ t: l.t.trim(), cx: l.x + (l.w || 0) / 2, cy: l.y + (l.h || 0) / 2, x: l.x, h: l.h || 0.01 }));
    const RE_TETE = /num[ée]ro de constat|statut du (constat|rapport)|code d.?infraction|nom du d[ée]fendeur|immatriculation|compagnie|date d.?infraction|unit[ée] lieu/i;
    const RE_PIED = /[ée]mis\s*:|retir[ée]\s*:|annul[ée]*\s*\//i;
    const tetes = obs.filter((o) => RE_TETE.test(o.t)), pieds = obs.filter((o) => RE_PIED.test(o.t));
    const yTete = tetes.length ? Math.max(...tetes.map((o) => o.cy)) : -1;
    const yPied = pieds.length ? Math.min(...pieds.map((o) => o.cy)) : 2;
    const dansTable = (o) => o.cy > yTete + 0.003 && o.cy < yPied - 0.003 && !RE_TETE.test(o.t) && !RE_PIED.test(o.t)
      && !/constats? [ée]mis|session|derniers jours|choisir une date|rechercher|en cours|r[ée]imprimer|compl[ée]ments|remorquage|semblable|remplacer|^annulation$/i.test(o.t);
    // numéros de constat (13 à 16 chiffres)
    const numeros = [];
    for (const o of obs) if (dansTable(o)) for (const m of o.t.replace(/\s(?=\d)/g, "").matchAll(/\d{13,16}/g)) numeros.push({ no: m[0], y: o.cy, x: o.cx, o });
    numeros.sort((a, b) => a.y - b.y);
    const ec = []; for (let i = 1; i < numeros.length; i++) ec.push(numeros[i].y - numeros[i - 1].y);
    ec.sort((a, b) => a - b); let pas = ec.length ? ec[Math.floor(ec.length / 2)] : 0.02;
    let rangs = numeros.map((n) => ({ ...n }));
    // apparie une colonne (liste triée de haut en bas) aux rangées : dans l'ordre si le compte est le même,
    // sinon par position relative (le premier et le dernier élément de la colonne bornent la liste)
    const apparier = (items, poser) => {
      if (!items.length || !rangs.length) return;
      items.sort((a, b) => a.y - b.y);
      if (items.length === rangs.length) { items.forEach((it, i) => poser(rangs[i], it)); return; }
      const y0 = items[0].y, y1 = items[items.length - 1].y, r0 = rangs[0].y, r1 = rangs[rangs.length - 1].y;
      for (const it of items) {
        const yy = y1 > y0 && r1 > r0 && items.length > 2 ? r0 + ((it.y - y0) / (y1 - y0)) * (r1 - r0) : it.y;
        let m = null, d = Infinity; for (const r of rangs) { const e = Math.abs(r.y - yy); if (e < d) { d = e; m = r; } }
        if (m && d < pas * 0.6) poser(m, it);
      }
    };
    // statuts (« Demande » et « d'annulation » sur deux lignes d'une même case = un seul statut)
    const statutDe = (t) => (/annul|retir|retrait|\bdemande\b/.test(normIA(t)) ? "a" : "e");
    const morceaux = obs.filter((o) => dansTable(o) && /annul|retir|retrait|\bemis\b|\bdemande\b/.test(normIA(o.t)) && !/\d{13,16}/.test(o.t.replace(/\s/g, ""))).sort((a, b) => a.cy - b.cy);
    const statuts = [];
    for (const o of morceaux) {
      const g = statuts[statuts.length - 1], suite = g && /^d['’e]/i.test(o.t) && /demande\s*$/i.test(g.t);
      if (g && Math.abs(o.cx - g.cx) < 0.15 && (o.cy - g.y < pas * 0.45 || (suite && o.cy - g.y < pas))) g.t += " " + o.t; else statuts.push({ y: o.cy, cx: o.cx, t: o.t });
    }
    const dates = obs.filter((o) => dansTable(o) && /(20\d\d)-(\d\d)-(\d\d)/.test(o.t)).map((o) => ({ y: o.cy, m: o.t.match(/(20\d\d)-(\d\d)-(\d\d)/) }));
    const codes = obs.filter((o) => dansTable(o) && RE_CODE_INF.test(o.t)).map((o) => ({ y: o.cy, m: o.t.match(RE_CODE_INF) }));
    // Liste de référence : la colonne la plus complète (un numéro illisible n'efface pas la rangée)
    const lignesRow = /annul|retir|retrait|\bemis\b|\bdemande\b/.test(normIA(numeros.map((n) => n.o.t).join(" ")));
    const ref = lignesRow ? null : [statuts, dates, codes].filter((c) => c.length > rangs.length).sort((a, b) => b.length - a.length)[0];
    if (ref) {
      const lesNumeros = rangs; rangs = [...ref].sort((a, b) => a.y - b.y).map((it) => ({ no: "", y: it.y }));
      const e2 = []; for (let i = 1; i < rangs.length; i++) e2.push(rangs[i].y - rangs[i - 1].y); e2.sort((a, b) => a - b); if (e2.length) pas = e2[Math.floor(e2.length / 2)];
      // numéros : colonne voisine des statuts, donc rattachés à la rangée la plus proche en hauteur
      for (const it of lesNumeros) { let m = null, d = Infinity; for (const r of rangs) { const e = Math.abs(r.y - it.y); if (e < d && !r.no) { d = e; m = r; } } if (m && d < pas * 0.6) m.no = it.no; }
    }
    // statut écrit dans la même case que le numéro (lecture d'une rangée entière)
    if (lignesRow) { for (const r of rangs) if (r.o && /annul|retir|retrait|\bemis\b|\bdemande\b/.test(normIA(r.o.t))) r.s = statutDe(r.o.t); }
    else apparier(statuts, (r, it) => { r.s = statutDe(it.t) === "a" || r.s !== "a" ? statutDe(it.t) : r.s; });
    // dates d'infraction
    apparier(dates, (r, it) => { if (dateValide(+it.m[1], +it.m[2], +it.m[3])) r.d = `${it.m[1]}-${it.m[2]}-${it.m[3]}`; });
    // codes d'infraction : « 35 52COVR » d'un bloc, sinon codification et article lus à part
    if (codes.length) apparier(codes, (r, it) => { r.art = it.m[1].replace(",", "."); r.cod = it.m[2]; });
    else {
      const codifs = obs.filter((o) => dansTable(o) && RE_CODIF_SEULE.test(o.t)).map((o) => ({ y: o.cy, x: o.x, m: o.t.match(RE_CODIF_SEULE) }));
      apparier(codifs, (r, it) => { r.cod = it.m[1]; r.codX = it.x; });
      const xc = codifs.length ? codifs.reduce((a, c) => a + c.x, 0) / codifs.length : null;
      if (xc != null) apparier(obs.filter((o) => dansTable(o) && /^\d{1,3}([.,]\d{1,2})?$/.test(o.t) && o.x < xc && xc - o.x < 0.1).map((o) => ({ y: o.cy, t: o.t })), (r, it) => { r.art = it.t.replace(",", "."); });
    }
    // pied de liste : « Émis : 9 » et « Annulé / Retiré : 1 » (lus d'un bloc ou en morceaux)
    const tout = [...obs].sort((a, b) => (Math.abs(a.cy - b.cy) < 0.006 ? a.x - b.x : a.cy - b.cy)).map((o) => o.t).join(" ");
    const te = normIA(tout).match(/\bemis\s*:\s*(\d{1,4})\b/), ta = normIA(tout).match(/retire\s*:\s*(\d{1,4})\b/);
    const freq = {}; for (const r of rangs) if (r.d) freq[r.d] = (freq[r.d] || 0) + 1;
    const jourCommun = Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0] || aujourdhuiISO();
    // Diagnostic masqué : seuls statuts, codes, dates, en-têtes et 4 derniers chiffres des numéros restent lisibles
    const masquer = (t) => {
      if (/^\d{13,16}$/.test(t.replace(/\s/g, ""))) return "•".repeat(6) + t.replace(/\s/g, "").slice(-4);
      if (/annul|retir|retrait|\bemis\b|\bdemande\b/.test(normIA(t)) || RE_CODE_INF.test(t) || RE_CODIF_SEULE.test(t) || /^[\d\s:.,-]+$/.test(t) || RE_TETE.test(t) || /finalis/i.test(t)) return t;
      return t.replace(/[A-Za-zÀ-ÿ0-9]/g, "•");
    };
    const diag = [...obs].sort((a, b) => a.cy - b.cy || a.x - b.x).map((o) => `${o.cy.toFixed(3)} · ${o.cx.toFixed(2)} · ${masquer(o.t)}`);
    return { diag, pente: `${statuts.length} statuts, ${dates.length} dates, ${codes.length} codes pour ${rangs.length} rangées`,
      rangees: rangs.map((r) => ({ no: r.no, s: r.s || "e", d: r.d || jourCommun, art: r.art || "", cod: r.cod || "" })),
      totaux: te || ta ? { e: te ? +te[1] : null, a: ta ? +ta[1] : null } : null };
  }
  function initStatsCsr() {
    if (!sc.mois) sc.mois = aujourdhuiISO().slice(0, 7);
    if (sc.attente) rendreAttenteStats(); else $("#sc-resultat").hidden = true;
    rendreStatsCsr();
  }
  function statsParJour(d) {
    const j = {};
    for (const c of Object.values(d.constats)) { const x = (j[c.d] ||= { e: 0, a: 0, arts: {} }); x[c.s === "a" ? "a" : "e"]++; if (c.art && c.s !== "a") x.arts[c.art] = (x.arts[c.art] || 0) + 1; }
    for (const [k, v] of Object.entries(d.ajust || {})) { const x = (j[k] ||= { e: 0, a: 0, arts: {} }); x.e = Math.max(0, x.e + (v.e || 0)); x.a = Math.max(0, x.a + (v.a || 0)); }
    return j;
  }
  function rendreStatsCsr() {
    const d = lireStats(), j = statsParJour(d), [an, mo] = sc.mois.split("-").map(Number);
    $("#sc-mois").textContent = new Date(an, mo - 1, 1).toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    const premier = new Date(an, mo - 1, 1), nb = new Date(an, mo, 0).getDate(), decal = premier.getDay();
    const auj = aujourdhuiISO();
    let h = ["D", "L", "M", "M", "J", "V", "S"].map((x) => `<span class="sc-jsem">${x}</span>`).join("");
    for (let i = 0; i < decal; i++) h += `<span></span>`;
    let totE = 0, totA = 0; const arts = {};
    for (let k = 1; k <= nb; k++) {
      const iso = `${an}-${String(mo).padStart(2, "0")}-${String(k).padStart(2, "0")}`, x = j[iso];
      if (x) { totE += x.e; totA += x.a; for (const [a, n] of Object.entries(x.arts)) arts[a] = (arts[a] || 0) + n; }
      h += `<button type="button" class="sc-jour${x && (x.e || x.a) ? " plein" : ""}${iso === auj ? " auj" : ""}${iso === sc.jour ? " choisi" : ""}" data-sc-jour="${iso}"><span class="sc-n">${k}</span>${x && x.e ? `<b>${x.e}</b>` : ""}${x && x.a ? `<small>${x.a}</small>` : ""}</button>`;
    }
    $("#sc-grille").innerHTML = h;
    $("#sc-total-e").textContent = totE; $("#sc-total-a").textContent = totA;
    $("#sc-taux").textContent = totE + totA ? `${Math.round((totA / (totE + totA)) * 100)} % annulés ou retirés` : "Aucun constat ce mois-ci";
    const nomCat = Object.fromEntries(CATS_CONSTAT);
    const top = Object.entries(arts).sort((a, b) => b[1] - a[1]).slice(0, 6);
    $("#sc-articles").innerHTML = top.length ? top.map(([a, n]) => `<li><span>CSR art. ${esc(a)}<small>${esc(nomCat[categorieConstat(a)] || "")}</small></span><b>${n}</b></li>`).join("") : `<li class="aide">Les articles apparaîtront ici après la lecture d'une photo.</li>`;
    // détail d'un jour
    const x = sc.jour && j[sc.jour];
    $("#sc-detail").hidden = !sc.jour;
    if (sc.jour) {
      $("#sc-detail-titre").textContent = new Date(sc.jour + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
      $("#sc-detail-e").textContent = x ? x.e : 0; $("#sc-detail-a").textContent = x ? x.a : 0;
      const la = x ? Object.entries(x.arts).sort((a, b) => b[1] - a[1]) : [];
      $("#sc-detail-arts").textContent = la.length ? la.map(([a, n]) => `art. ${a} × ${n}`).join(" · ") : "";
    }
  }
  $("#sc-prec").addEventListener("click", () => { const [a, m] = sc.mois.split("-").map(Number), dd = new Date(a, m - 2, 1); sc.mois = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}`; sc.jour = null; rendreStatsCsr(); });
  $("#sc-suiv").addEventListener("click", () => { const [a, m] = sc.mois.split("-").map(Number), dd = new Date(a, m, 1); sc.mois = `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, "0")}`; sc.jour = null; rendreStatsCsr(); });
  $("#sc-grille").addEventListener("click", (e) => { const b = e.target.closest("[data-sc-jour]"); if (!b) return; sc.jour = sc.jour === b.dataset.scJour ? null : b.dataset.scJour; rendreStatsCsr(); });
  $("#sc-detail").addEventListener("click", (e) => {
    const b = e.target.closest("[data-sc-ajust]"); if (!b || !sc.jour) return;
    const d = lireStats(), j = statsParJour(d)[sc.jour] || { e: 0, a: 0 }, [k, v] = b.dataset.scAjust.split(":");
    if (+v < 0 && !j[k]) return;
    const a = (d.ajust[sc.jour] ||= { e: 0, a: 0 }); a[k] = (a[k] || 0) + +v;
    if (ecrireStats(d)) rendreStatsCsr();
  });
  $("#sc-effacer-jour").addEventListener("click", () => {
    if (!sc.jour || !confirm("Effacer les statistiques de ce jour sur cet appareil ?")) return;
    const d = lireStats();
    for (const [k, c] of Object.entries(d.constats)) if (c.d === sc.jour) delete d.constats[k];
    delete d.ajust[sc.jour];
    if (ecrireStats(d)) { toast("Jour effacé."); rendreStatsCsr(); }
  });
  $("#sc-tout-effacer").addEventListener("click", () => {
    if (!confirm("Effacer toutes vos statistiques CSR de cet appareil ? Cette action est définitive.")) return;
    try { localStorage.removeItem(cleStats()); } catch { /* facultatif */ }
    sc.dernier = null; $("#sc-resultat").hidden = true; toast("Statistiques effacées."); rendreStatsCsr();
  });
  $("#sc-photo").addEventListener("click", () => $("#sc-photo-fichier").click());
  $("#sc-photo-galerie-btn").addEventListener("click", () => $("#sc-photo-galerie").click());
  $("#sc-photo-galerie").addEventListener("change", (e) => {
    if (!e.target.files || !e.target.files.length) return;
    const cible = $("#sc-photo-fichier"), dt = new DataTransfer(); dt.items.add(e.target.files[0]); cible.files = dt.files; e.target.value = "";
    cible.dispatchEvent(new Event("change"));
  });
  $("#sc-photo-fichier").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0]; e.target.value = ""; if (!f) return;
    const etatP = $("#sc-photo-etat"), res = $("#sc-resultat");
    $("#sc-photo").disabled = true; etatP.textContent = pontNatifRegistre ? "Lecture de la photo…" : "Lecture de la photo… (la première fois, le module de lecture se télécharge : quelques secondes)";
    let canvas = null, lignes = null;
    try {
      canvas = await preparerPhoto(f, 3200);
      try { lignes = await lireTextePhoto(canvas); } catch { lignes = await lireTextePhoto(canvas, false); }
      const r = analyserStatsCsr(lignes);
      if (!r.rangees.length && !r.totaux) { etatP.textContent = "Aucun constat reconnu. Photographiez l'écran de vos constats émis bien en face, toute la liste visible, sans reflet."; sc.attente = r; rendreAttenteStats(); return; }
      // On montre d'abord ce qui a été lu : l'agent corrige un statut ou un article au besoin, puis enregistre
      sc.attente = r;
      rendreAttenteStats();
      etatP.textContent = "La photo a été lue sur l'appareil, puis oubliée. Vérifiez la liste, corrigez au besoin, puis enregistrez.";
    } catch (err) {
      etatP.textContent = "Lecture impossible : " + String((err && err.message) || err).replace(/^Error:\s*/, "") + ".";
    } finally { if (canvas) { canvas.width = 0; canvas.height = 0; } lignes = null; $("#sc-photo").disabled = false; }
  });
  function rendreAttenteStats() {
    const r = sc.attente, res = $("#sc-resultat"); if (!r) return;
    const e1 = r.rangees.filter((x) => x.s === "e").length, a1 = r.rangees.length - e1;
    const ecart = r.totaux && ((r.totaux.e != null && r.totaux.e !== e1) || (r.totaux.a != null && r.totaux.a !== a1));
    res.className = "sc-resultat sc-attente" + (ecart ? " sc-ecart" : "");
    res.innerHTML = `<b>${r.rangees.length} constat${r.rangees.length > 1 ? "s" : ""} lu${r.rangees.length > 1 ? "s" : ""} : ${e1} émis, ${a1} annulé${a1 > 1 ? "s" : ""} ou retiré${a1 > 1 ? "s" : ""}</b>`
      + (r.totaux ? `<br><small>Le bas de l'écran indique ${r.totaux.e ?? "?"} émis et ${r.totaux.a ?? "?"} annulé(s) ou retiré(s)${ecart ? " : corrigez les lignes ci-dessous." : " : ça concorde."}</small>` : "")
      + `<ul class="sc-lus">${r.rangees.map((x, i) => `<li><span class="sc-no">${x.no ? "•••" + esc(x.no.slice(-4)) : "n° ?"}</span>
          <button type="button" class="sc-statut ${x.s === "a" ? "a" : "e"}" data-sc-bascule="${i}" aria-label="Changer le statut">${x.s === "a" ? "Annulé" : "Émis"}</button>
          <input class="sc-art" data-sc-art="${i}" value="${esc(x.art)}" placeholder="art." inputmode="decimal" maxlength="7" aria-label="Article">
          <small>${esc(new Date(x.d + "T12:00").toLocaleDateString("fr-CA", { day: "numeric", month: "short" }))}</small>
          <button type="button" class="sc-retirer" data-sc-retirer="${i}" aria-label="Retirer cette ligne">✕</button></li>`).join("")}</ul>
        <button type="button" class="lien" id="sc-ajouter-ligne">+ Ajouter un constat manquant</button>
        <p class="aide">Touchez un statut pour le changer. ✕ retire une ligne mal lue. « n° ? » : numéro illisible, la ligne compte quand même.</p>
        <details class="sc-diag"><summary>Ce que l'iPhone a lu (noms et plaques masqués)</summary><p class="aide">${r.pente} · ${(r.diag || []).length} morceaux de texte. Envoyez une capture de cette liste si la lecture est mauvaise.</p><pre>${esc((r.diag || []).join("\n"))}</pre></details>
        <div class="sc-attente-actions"><button type="button" class="btn-principal" id="sc-enregistrer">Enregistrer</button><button type="button" class="btn-secondaire" id="sc-abandon">Annuler</button></div>`;
    res.hidden = false;
  }
  $("#sc-resultat").addEventListener("click", async (e) => {
    const r = sc.attente;
    const bs = e.target.closest("[data-sc-bascule]"); if (bs && r) { const x = r.rangees[+bs.dataset.scBascule]; x.s = x.s === "a" ? "e" : "a"; rendreAttenteStats(); return; }
    const rt = e.target.closest("[data-sc-retirer]"); if (rt && r) { r.rangees.splice(+rt.dataset.scRetirer, 1); rendreAttenteStats(); return; }
    if (e.target.closest("#sc-abandon")) { sc.attente = null; $("#sc-resultat").hidden = true; return; }
    if (e.target.closest("#sc-ajouter-ligne") && r) {
      const e1 = r.rangees.filter((x) => x.s === "e").length, a1 = r.rangees.length - e1;
      const s2 = r.totaux && r.totaux.a != null && a1 < r.totaux.a ? "a" : "e"; // il manque une annulation selon le bas de l'écran
      r.rangees.push({ no: "", s: s2, d: (r.rangees[0] && r.rangees[0].d) || aujourdhuiISO(), art: "", cod: "" }); rendreAttenteStats(); return;
    }
    if (e.target.closest("#sc-enregistrer") && r) {
      const d = lireStats(); let nouveaux = 0, changes = 0;
      for (const x of r.rangees) {
        const k = await empreinte(x.no ? x.no.slice(-10) : `sans-numero|${x.d}|${x.art}|${x.cod}|${Math.random()}`), av = d.constats[k];
        if (!av) nouveaux++; else if (av.s !== x.s || av.d !== x.d || av.art !== x.art) changes++;
        d.constats[k] = { d: x.d, s: x.s, art: x.art, cod: x.cod };
      }
      if (!ecrireStats(d)) return;
      const jours = [...new Set(r.rangees.map((x) => x.d))].sort();
      sc.jour = jours[jours.length - 1] || sc.jour; if (sc.jour) sc.mois = sc.jour.slice(0, 7);
      sc.attente = null;
      const res = $("#sc-resultat"); res.className = "sc-resultat";
      res.innerHTML = `<b>Enregistré.</b> ${nouveaux} nouveau${nouveaux > 1 ? "x" : ""}${changes ? `, ${changes} mis à jour` : ""}, ${r.rangees.length - nouveaux - changes} déjà compté${r.rangees.length - nouveaux - changes > 1 ? "s" : ""}.`;
      rendreStatsCsr();
    }
  });
  $("#sc-resultat").addEventListener("change", (e) => {
    const a = e.target.closest("[data-sc-art]"); if (!a || !sc.attente) return;
    sc.attente.rangees[+a.dataset.scArt].art = a.value.trim().replace(",", ".");
  });
  let articlesCsr = null;
  async function remplirArticlesCsr() {
    if (articlesCsr) return;
    try {
      const d = await charger("csr.json");
      articlesCsr = new Map(d.map((a) => [String(a.numero), a]));
      $("#ct-articles").innerHTML = d.map((a) => `<option value="${esc(a.numero)}"></option>`).join("");
    } catch { articlesCsr = new Map(); }
  }
  function majArticleConstat() {
    const no = $("#ct-article").value.trim().replace(/^art\.?\s*/i, "");
    const a = articlesCsr && articlesCsr.get(no);
    $("#ct-article-texte").textContent = a ? (a.texte || "").replace(/\s+/g, " ").slice(0, 160) + ((a.texte || "").length > 160 ? "…" : "") : no ? "Article introuvable dans le CSR de l'app : vérifiez le numéro." : "";
  }
  function choisirTypeConstat(t) { ct.type = t; $$("[data-ct-type]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.ctType === t))); }
  function majCoordConstat() { $("#ct-coord").textContent = ct.lat != null ? `${ct.lat.toFixed(5)}, ${ct.lon.toFixed(5)}` : ""; $("#ct-position").textContent = ct.lat != null ? "Mettre à jour ma position" : "Ajouter ma position GPS"; }
  function editerConstat(c) {
    remplirArticlesCsr();
    ct.edition = c ? c.id : null;
    $("#ct-titre").textContent = c ? "Modifier le constat" : "Nouveau constat";
    $("#ct-numero").value = c ? c.numero : "";
    choisirTypeConstat(c ? c.type || "100400" : "100400");
    const maintenant = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    $("#ct-date").value = c ? c.date : maintenant;
    $("#ct-article").value = c ? c.article : "";
    $("#ct-codif").value = c ? c.codification || "" : "";
    $("#ct-infraction").value = c ? c.infraction || "" : "";
    $("#ct-lieu").value = c ? c.lieu || "" : "";
    $("#ct-narration").value = c ? c.narration || "" : "";
    ct.lat = c && c.lat != null ? c.lat : null; ct.lon = c && c.lon != null ? c.lon : null;
    majCoordConstat(); majArticleConstat();
    $("#ct-supprimer").hidden = !c;
    $$("#ct-form .ct-auto").forEach((x) => x.classList.remove("ct-auto"));
    $("#ct-photo-etat").textContent = "La photo est lue sur cet appareil, puis oubliée : seuls le numéro, l'infraction (article, codification, description) et l'emplacement sont pris. Le nom, l'adresse, la date de naissance, le permis et la plaque sont ignorés.";
    $("#ct-voile").hidden = false;
    if (!c) setTimeout(() => $("#ct-numero").focus(), 50);
  }
  $("#ct-ouvrir").addEventListener("click", ouvrirConstats);
  $("#ct-verrouiller").addEventListener("click", async () => { try { await appelRegistre("verrouiller"); } catch { /* déjà verrouillé */ } afficherVerrouConstats(); });
  $("#ct-q").addEventListener("input", rendreConstats);
  $$("[data-ct-filtre]").forEach((b) => b.addEventListener("click", () => { ct.filtre = b.dataset.ctFiltre; rendreConstats(); }));
  $("#ct-nouveau").addEventListener("click", () => editerConstat(null));
  $("#ct-fermer").addEventListener("click", () => ($("#ct-voile").hidden = true));
  $$("[data-ct-type]").forEach((b) => b.addEventListener("click", () => choisirTypeConstat(b.dataset.ctType)));
  $("#ct-article").addEventListener("input", majArticleConstat);
  $("#ct-position").addEventListener("click", () => {
    if (!navigator.geolocation) return toast("La localisation n'est pas offerte sur cet appareil.");
    toast("Recherche de votre position…");
    navigator.geolocation.getCurrentPosition(
      (p) => { ct.lat = Math.round(p.coords.latitude * 1e6) / 1e6; ct.lon = Math.round(p.coords.longitude * 1e6) / 1e6; majCoordConstat(); },
      () => toast("Position refusée ou introuvable."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
  $("#ct-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const numero = $("#ct-numero").value.trim().toUpperCase();
    const article = $("#ct-article").value.trim().replace(/^art\.?\s*/i, "");
    if (!numero || !article) return toast("Inscrivez le numéro du constat et l'article.");
    if (ct.liste.some((x) => x.id !== ct.edition && norm(x.numero) === norm(numero))) return toast("Ce numéro de constat est déjà dans l'historique.");
    const fiche = { numero, type: ct.type, date: $("#ct-date").value, article, codification: $("#ct-codif").value.trim(), infraction: $("#ct-infraction").value.trim(), lieu: $("#ct-lieu").value.trim(), lat: ct.lat, lon: ct.lon, narration: $("#ct-narration").value.trim(), modifie: new Date().toISOString() };
    const avant = ct.liste.slice();
    if (ct.edition) ct.liste = ct.liste.map((x) => (x.id === ct.edition ? { ...x, ...fiche } : x));
    else ct.liste.push({ id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())), cree: fiche.modifie, ...fiche });
    if (!(await sauverConstats())) { ct.liste = avant; return; }
    $("#ct-voile").hidden = true;
    toast(ct.edition ? "Constat modifié." : "Constat enregistré sur cet appareil.");
    rendreConstats();
  });
  $("#ct-supprimer").addEventListener("click", async () => {
    const c = ct.liste.find((x) => x.id === ct.edition);
    if (!c || !confirm(`Supprimer le constat ${c.numero} de cet appareil ?`)) return;
    const avant = ct.liste.slice();
    ct.liste = ct.liste.filter((x) => x.id !== c.id);
    if (!(await sauverConstats())) { ct.liste = avant; return; }
    $("#ct-voile").hidden = true; toast("Constat supprimé."); rendreConstats();
  });
  $("#ct-tout-effacer").addEventListener("click", async () => {
    if (!ct.liste.length || !confirm(`Effacer les ${ct.liste.length} constats de cet appareil ? Cette action est définitive.`)) return;
    try { await appelRegistre("effacer"); ct.liste = []; rendreConstats(); toast("Historique effacé."); } catch { toast("Effacement impossible."); }
  });

  /* ---------------- Code de la sécurité routière ---------------- */
  const RACCOURCIS = [
    ["Cellulaire", "443.1"], ["Vitesse", "vitesse excède"], ["Ceinture", "ceinture de sécurité"], ["Alcool", "alcool"],
    ["Feu rouge", "feu rouge"], ["Arrêt obligatoire", "panneau arrêt"], ["Pneus d'hiver", "pneus conçus spécifiquement pour la conduite hivernale"],
    ["Corridor de sécurité", "véhicule d'urgence immobilisé"], ["Permis", "permis de conduire"], ["Immatriculation", "immatriculation"],
    ["Délit de fuite", "accident"], ["Grand excès", "grand excès de vitesse"], ["Points d’inaptitude", "points"],
  ];

  const RACCOURCIS_LOI = {
    csr: RACCOURCIS,
    criminel: [["Capacité affaiblie", "320.14"], ["Refus d'obtempérer", "320.15"], ["Délit de fuite", "320.16"], ["Conduite dangereuse", "320.13"],
      ["Voies de fait", "265"], ["Menaces", "264.1"], ["Harcèlement", "264"], ["Vol", "334"], ["Méfait", "430"], ["Bris de condition", "145"],
      ["Arrestation sans mandat", "495"], ["Entrave", "129"]],
    cannabis: [["Possession", "8"], ["Distribution", "9"], ["Vente", "10"], ["Culture", "12"]],
    drogues: [["Possession", "4"], ["Trafic", "5"], ["Production", "7"], ["Définitions", "2"]],
  };
  // Lois et règlements offerts (textes publics, dans data/)
  const JUSTICE = "https://laws-lois.justice.gc.ca/fra/";
  const LOIS = {
    csr: { nom: "Code de la sécurité routière", court: "CSR", ref: "RLRQ, c. C-24.2", fichier: "csr.json", lien: (n) => `${LEGIS}#se:${n.replace(/\./g, "_")}`, site: "LégisQuébec" },
    vhr: { nom: "Loi sur les véhicules hors route", court: "LVHR", ref: "RLRQ, c. V-1.3", fichier: "lois/vhr.json", lien: (n) => `https://www.legisquebec.gouv.qc.ca/fr/document/lc/V-1.3#se:${n.replace(/\./g, "_")}`, site: "LégisQuébec" },
    transport: { nom: "Loi concernant le transport rémunéré de personnes par automobile", court: "LTRPA", ref: "RLRQ, c. T-11.2", fichier: "lois/transport.json", lien: (n) => `https://www.legisquebec.gouv.qc.ca/fr/document/lc/T-11.2#se:${n.replace(/\./g, "_")}`, site: "LégisQuébec" },
    assurance: { nom: "Loi sur l'assurance automobile", court: "LAA", ref: "RLRQ, c. A-25", fichier: "lois/assurance.json", lien: (n) => `https://www.legisquebec.gouv.qc.ca/fr/document/lc/A-25#se:${n.replace(/\./g, "_")}`, site: "LégisQuébec" },
    "petits-batiments": { nom: "Règlement sur les petits bâtiments", court: "RPB", ref: "DORS/2010-91", fichier: "lois/petits-batiments.json", lien: () => `${JUSTICE}reglements/DORS-2010-91/TexteComplet.html`, site: "Justice Canada" },
    competence: { nom: "Règlement sur la compétence des conducteurs d'embarcations de plaisance", court: "RCCEP", ref: "DORS/99-53", fichier: "lois/competence.json", lien: () => `${JUSTICE}reglements/DORS-99-53/TexteComplet.html`, site: "Justice Canada" },
    restrictions: { nom: "Règlement sur les restrictions visant l'utilisation des bâtiments", court: "RRVUB", ref: "DORS/2008-120", fichier: "lois/restrictions.json", lien: () => `${JUSTICE}reglements/DORS-2008-120/TexteComplet.html`, site: "Justice Canada" },
    criminel: { nom: "Code criminel", court: "C.cr.", ref: "L.R.C. 1985, ch. C-46", fichier: "lois/criminel.json", lien: (n) => `${JUSTICE}lois/C-46/section-${n}.html`, site: "Justice Canada" },
    cannabis: { nom: "Loi sur le cannabis", court: "LC", ref: "L.C. 2018, ch. 16", fichier: "lois/cannabis.json", lien: (n) => `${JUSTICE}lois/C-24.5/section-${n}.html`, site: "Justice Canada" },
    drogues: { nom: "Loi réglementant certaines drogues et autres substances", court: "LRCDAS", ref: "L.C. 1996, ch. 19", fichier: "lois/drogues.json", lien: (n) => `${JUSTICE}lois/C-38.8/section-${n}.html`, site: "Justice Canada" },
    marine: { nom: "Loi de 2001 sur la marine marchande du Canada", court: "LMMC", ref: "L.C. 2001, ch. 26", fichier: "lois/marine.json", lien: () => `${JUSTICE}lois/c-10.15/TexteComplet.html`, site: "Justice Canada" },
  };
  etat.loi = (() => { try { const l = localStorage.getItem("pm-loi"); return LOIS[l] ? l : "csr"; } catch { return "csr"; } })();
  $("#loi-choix").value = etat.loi;
  $("#loi-choix").addEventListener("change", (e) => {
    etat.loi = e.target.value;
    try { localStorage.setItem("pm-loi", etat.loi); } catch { /* facultatif */ }
    etat.csr = null; $("#csr-q").value = ""; $("#csr-article").hidden = true; $(".csr-corps").classList.remove("avec-article");
    initCsr();
  });
  const loiCourante = () => LOIS[etat.loi] || LOIS.csr;

  /* Favoris : articles marqués d'une étoile, par membre (table lois_favoris, visible par lui seul) */
  const favoris = { liste: null, enCours: null };
  const cleFav = (loi, no) => loi + "|" + no;
  const ETOILE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.2 2.7 5.5 6 .9-4.35 4.25 1.03 6L12 17l-5.38 2.85 1.03-6L3.3 9.6l6-.9z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
  async function chargerFavoris(forcer) {
    if (favoris.liste && !forcer) return favoris.liste;
    if (!favoris.enCours || forcer) {
      favoris.enCours = sb.from("lois_favoris").select("loi, numero, cree_le").order("cree_le", { ascending: false })
        .then(({ data }) => { favoris.liste = data || []; majNbFavoris(); return favoris.liste; });
    }
    return favoris.enCours;
  }
  const estFavori = (loi, no) => !!(favoris.liste || []).some((f) => cleFav(f.loi, f.numero) === cleFav(loi, no));
  function majNbFavoris() { $("#nb-fav").textContent = favoris.liste && favoris.liste.length ? favoris.liste.length : ""; }
  async function basculerFavori(loi, no) {
    await chargerFavoris();
    const deja = estFavori(loi, no);
    const { error } = deja
      ? await sb.from("lois_favoris").delete().eq("loi", loi).eq("numero", no)
      : await sb.from("lois_favoris").insert({ loi, numero: no });
    if (error) { toast(traduireErreur(error)); return deja; }
    if (deja) favoris.liste = favoris.liste.filter((f) => cleFav(f.loi, f.numero) !== cleFav(loi, no));
    else favoris.liste.unshift({ loi, numero: no, cree_le: new Date().toISOString() });
    majNbFavoris();
    toast(deja ? "Retiré des favoris" : `${(LOIS[loi] || {}).court || ""} art. ${no} ajouté aux favoris ★`);
    return !deja;
  }
  async function rendreFavoris() {
    const el = $("#fav-contenu");
    if (!favoris.liste) el.innerHTML = `<p class="etat">Chargement de vos favoris…</p>`;
    const liste = await chargerFavoris();
    if (!liste.length) {
      el.innerHTML = `<div class="fav-vide"><b>Aucun favori pour le moment</b>Ouvrez un article dans l'onglet Articles, puis touchez « Ajouter aux favoris ».</div>`;
      return;
    }
    const parLoi = Object.keys(LOIS).map((k) => [k, liste.filter((f) => f.loi === k)]).filter(([, l]) => l.length);
    const textes = {};
    await Promise.all(parLoi.map(async ([k]) => {
      try { const brut = await charger(LOIS[k].fichier); textes[k] = Array.isArray(brut) ? brut : brut.articles; } catch { textes[k] = []; }
    }));
    const ordre = (k, no) => { const a = textes[k].find((x) => x.numero === no); return a ? a.ordre ?? textes[k].indexOf(a) : 1e9; };
    el.innerHTML = parLoi.map(([k, l]) => `<section class="fav-groupe"><h4>${esc(LOIS[k].nom)} · ${esc(LOIS[k].court)}</h4><ul class="fav-liste">${
      l.slice().sort((a, b) => ordre(k, a.numero) - ordre(k, b.numero)).map((f) => {
        const a = textes[k].find((x) => x.numero === f.numero);
        return `<li><button class="fav-ouvrir" data-fav-loi="${esc(k)}" data-fav-no="${esc(f.numero)}"><span class="no-art">${esc(f.numero)}</span>
          <span class="extrait-bloc"><small>${esc(a ? a.section || a.chapitre || a.titre || "" : "")}</small><span class="extrait">${esc(a ? a.texte.replace(/\s+/g, " ").slice(0, 260) : "Article introuvable dans la version actuelle du texte.")}</span></span></button>
          <button class="fav-retirer" data-fav-retirer data-fav-loi="${esc(k)}" data-fav-no="${esc(f.numero)}" aria-label="Retirer l'article ${esc(f.numero)} des favoris" title="Retirer des favoris">★</button></li>`;
      }).join("")}</ul></section>`).join("");
    $$(".fav-ouvrir", el).forEach((b) => b.addEventListener("click", () => ouvrirFavori(b.dataset.favLoi, b.dataset.favNo)));
    $$("[data-fav-retirer]", el).forEach((b) => b.addEventListener("click", async () => { await basculerFavori(b.dataset.favLoi, b.dataset.favNo); rendreFavoris(); }));
  }
  async function ouvrirFavori(loi, no) {
    ongletLois("articles");
    if (etat.loi !== loi || !etat.csr || !etat.csr.length) {
      etat.loi = loi; $("#loi-choix").value = loi;
      try { localStorage.setItem("pm-loi", loi); } catch { /* facultatif */ }
      etat.csr = null;
      await initCsr();
    }
    $("#csr-q").value = no;
    chercherCsr();
    ouvrirArticle(etat.csr.find((a) => a.numero === no));
  }

  // Synonymes de recherche : le texte de loi n'emploie pas toujours les mots du terrain
  const SYNONYMES = {
    cellulaire: ["cellulaire", "telephon", "appareil portatif"], cell: ["cellulaire", "telephon", "appareil portatif"], texto: ["telephon", "appareil portatif", "ecran"],
    telephone: ["telephon", "cellulaire"], alcool: ["alcool", "alcoolemie"], alcootest: ["alcool", "echantillon d haleine"], ivresse: ["alcool", "capacite de conduite"],
    drogue: ["drogue", "capacite de conduite", "substance"], vitesse: ["vitesse"], ceinture: ["ceinture"], siege: ["siege", "ensemble de retenue"],
    plaque: ["plaque"], immat: ["immatricul"], permis: ["permis"], assurance: ["assurance", "attestation"], pneus: ["pneu"], hiver: ["hivernal", "hiver"],
    pieton: ["pieton"], velo: ["bicyclette", "cycliste", "velo"], cycliste: ["cycliste", "bicyclette"], trottinette: ["trottinette", "aide a la mobilite motorisee"],
    autobus: ["autobus"], scolaire: ["scolaire", "ecolier"], camion: ["vehicule lourd", "camion"], remorque: ["remorque"], stationnement: ["stationn", "immobilis"],
    fuite: ["accident", "lieux"], accident: ["accident"], urgence: ["urgence"], gyrophare: ["feux rouges", "clignotant", "urgence"], phares: ["phare", "feux"],
    agent: ["agent de la paix"], saisie: ["saisi", "fourriere"], fourriere: ["fourriere"], suspension: ["suspension", "suspendu", "sanction"], points: ["points d inaptitude"],
  };
  const groupesRecherche = (termes) => termes.map((t) => SYNONYMES[t] || (t.length > 5 && SYNONYMES[t.replace(/s$/, "")]) || [t]);

  // Amendes : repérées dans le texte même du CSR (« Quiconque contrevient à l'article X … amende de A $ à B $ »)
  let sanctions = null;
  function indexerSanctions(arts) {
    const nums = arts.map((a) => a.numero), pos = new Map(nums.map((n, i) => [n, i]));
    const reAmende = /amende\s+(?:minimale\s+)?de\s+([\d\s  ]+)\s*\$\s+à\s+([\d\s  ]+)\s*\$/g;
    const reRefs = /articles?\s+((?:\d+(?:\.\d+)*(?!\s*°)(?:\s*(?:,|à|ou|et)\s*(?=\d))?)+)/g;
    const reQui = /(Quiconque|(?:Le|La|L[’']|Toute?|Tout)\s?[^.;]{0,90}?)\s+(?:qui\s+)?(?:contrevient|contrevenant|ne respecte)/g;
    const map = new Map();
    for (const a of arts) {
      for (const al of a.texte.split("\n")) {
        let debut = 0, m;
        reAmende.lastIndex = 0;
        while ((m = reAmende.exec(al))) {
          const pre = al.slice(debut, m.index); debut = m.index + m[0].length;
          if (!/contrevient|contrevenant|ne respecte pas/.test(pre)) continue;
          const min = +m[1].replace(/\D/g, ""), max = +m[2].replace(/\D/g, "");
          let qui = ""; let q; reQui.lastIndex = 0; while ((q = reQui.exec(pre))) qui = q[1];
          qui = /^Quiconque$/i.test(qui) ? "" : qui.replace(/\s+/g, " ").trim().slice(0, 80);
          const cibles = [];
          let r; reRefs.lastIndex = 0;
          while ((r = reRefs.exec(pre))) {
            const t = r[1].match(/\d+(?:\.\d+)*|à/g) || [];
            for (let i = 0; i < t.length; i++) {
              if (t[i] === "à") continue;
              if (t[i + 1] === "à" && pos.has(t[i]) && pos.has(t[i + 2])) { cibles.push(...nums.slice(pos.get(t[i]), pos.get(t[i + 2]) + 1)); i += 2; }
              else cibles.push(t[i]);
            }
          }
          for (const c of new Set(cibles)) {
            if (!pos.has(c) || c === a.numero) continue;
            const l = map.get(c) || [];
            if (!l.some((x) => x.min === min && x.max === max && x.art === a.numero && x.qui === qui)) l.push({ min, max, art: a.numero, qui });
            map.set(c, l);
          }
        }
      }
    }
    // Articles qui prévoient une amende → articles visés
    const inverse = new Map();
    for (const [c, l] of map) for (const x of l) { const v = inverse.get(x.art) || new Set(); v.add(c); inverse.set(x.art, v); }
    return { map, inverse };
  }
  // Points d'inaptitude : annexe du Règlement sur les points d'inaptitude (C-24.2, r. 37), mise à jour chaque lundi
  let pointsCsr = null;
  const pointsDe = (no) => (pointsCsr && pointsCsr.get(no)) || [];
  const resumePoints = (l) => { const fixes = l.filter((e) => e.points); if (fixes.length) return Math.max(...fixes.map((e) => e.points)) + " pts"; return l.some((e) => e.paliers) ? "points selon l'excès" : ""; };
  const fmtAmende = (x) => `${x.min.toLocaleString("fr-CA")} $ à ${x.max.toLocaleString("fr-CA")} $`;
  const ARTICLES_VITESSE = new Set(["299", "327", "328", "329", "330", "516", "516.1", "516.2"]);

  // Articles consultés récemment (sur l'appareil, par loi)
  const cleRecents = () => "pm-lois-recents-" + etat.loi;
  const lireRecents = () => { try { return JSON.parse(localStorage.getItem(cleRecents()) || "[]"); } catch { return []; } };
  function noterRecent(no) { try { localStorage.setItem(cleRecents(), JSON.stringify([no, ...lireRecents().filter((x) => x !== no)].slice(0, 8))); } catch { /* facultatif */ } }
  function rendreRecents() {
    const el = $("#csr-recents"); if (!el) return;
    const l = lireRecents().filter((n) => etat.csr && etat.csr.some((a) => a.numero === n));
    el.hidden = !l.length || !!$("#csr-q").value.trim();
    el.innerHTML = l.length ? `<span class="ref">Consultés récemment</span>` + l.map((n) => `<button type="button" data-recent="${esc(n)}">${esc(n)}</button>`).join("") : "";
    $$("[data-recent]", el).forEach((b) => b.addEventListener("click", () => { $("#csr-q").value = b.dataset.recent; chercherCsr(); }));
  }

  async function initCsr() {
    chargerFavoris().then(() => { if (etat.csr && etat.csr.length && $("#csr-q")) marquerEtoiles(); });
    if (etat.csr) return;
    etat.csr = [];
    const loi = loiCourante();
    $("#loi-titre").textContent = loi.nom;
    $("#loi-ref").textContent = loi.ref;
    $("#csr-q").placeholder = etat.loi === "csr" ? "Article (ex. 328) ou mots-clés (ex. cellulaire)" : "Numéro d'article ou mots-clés";
    const raccourcis = RACCOURCIS_LOI[etat.loi] || [];
    $("#csr-raccourcis").hidden = !raccourcis.length;
    $("#csr-raccourcis").innerHTML = raccourcis.map(([l, q]) => `<button data-q="${esc(q)}">${esc(l)}</button>`).join("");
    $$("#csr-raccourcis button").forEach((b) => b.addEventListener("click", () => { $("#csr-q").value = b.dataset.q; chercherCsr(); }));
    $("#csr-etat").textContent = "Chargement du Code…";
    try {
      const brut = await charger(loi.fichier);
      const tous = Array.isArray(brut) ? brut : brut.articles;
      if (!Array.isArray(brut) && brut.maj) $("#loi-ref").textContent = `${loi.ref} · texte du ${new Date(brut.maj + "T12:00").toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}`;
      etat.csr = tous.map((a) => ({ ...a, _n: norm(a.numero + " " + (a.section || "") + " " + a.texte) }));
      sanctions = etat.loi === "csr" ? indexerSanctions(etat.csr) : null;
      pointsCsr = null;
      if (etat.loi === "csr") {
        try {
          const pts = await charger("points_inaptitude.json"), m = new Map();
          for (const e of pts.entrees || []) for (const n of e.articles) { const l = m.get(n) || []; l.push(e); m.set(n, l); }
          pointsCsr = m;
        } catch { pointsCsr = null; }
      }
    } catch (e) {
      $("#csr-etat").textContent = traduireErreur(e);
      return;
    }
    if (!etat.csr.length) {
      $("#csr-etat").innerHTML = `Le texte du Code n'est pas encore chargé dans Police Management. Consultez-le sur <a href="${LEGIS}" target="_blank" rel="noopener">LégisQuébec</a>.`;
      return;
    }
    chercherCsr();
  }

  function surligner(texte, termes) {
    let h = esc(texte);
    if (!termes.length) return h;
    const motif = termes.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    // Correspondance tolérante aux accents : on construit une regex par caractère.
    const tolerant = motif.replace(/[aeiouc]/g, (c) => ({ a: "[aàâä]", e: "[eéèêë]", i: "[iîï]", o: "[oôö]", u: "[uùûü]", c: "[cç]" }[c]));
    try { return h.replace(new RegExp("(" + tolerant + ")", "gi"), "<mark>$1</mark>"); } catch { return h; }
  }

  function extrait(a, termes) {
    const t = a.texte.replace(/\s+/g, " ");
    if (!termes.length) return t.slice(0, 180);
    const n = norm(t);
    const i = n.indexOf(termes[0]);
    const debut = Math.max(0, i - 50);
    return (debut ? "… " : "") + t.slice(debut, debut + 200);
  }

  let csrMinuteur;
  $("#csr-q").addEventListener("input", () => { clearTimeout(csrMinuteur); csrMinuteur = setTimeout(chercherCsr, 160); });

  function chercherCsr() {
    if (!etat.csr || !etat.csr.length) return;
    const brut = $("#csr-q").value.trim();
    const q = norm(brut).replace(/^(art(icle)?\.?\s*)/, "");
    let res;
    let termes = [];
    if (!q) {
      res = etat.csr;
    } else if (q === ":points" || q === "points") {
      res = pointsCsr ? etat.csr.filter((a) => pointsCsr.has(a.numero)) : [];
    } else if (/^\d+(\.\d+)*$/.test(q)) {
      const exact = etat.csr.filter((a) => a.numero === q);
      const prefixe = etat.csr.filter((a) => a.numero !== q && a.numero.startsWith(q + "."));
      res = exact.concat(prefixe);
      if (exact.length === 1 && !prefixe.length) ouvrirArticle(exact[0]);
    } else {
      const mots = q.split(" ").filter((t) => t.length > 1);
      const groupes = groupesRecherche(mots);
      termes = [...new Set(groupes.flat())];
      res = etat.csr
        .filter((a) => groupes.every((g) => g.some((t) => a._n.includes(t))))
        .map((a) => ({ a, s: groupes.reduce((s, g) => s + g.reduce((x, t) => x + a._n.split(t).length - 1, 0), 0) + (a._n.includes(q) ? 20 : 0) + (sanctions && sanctions.map.has(a.numero) ? 3 : 0) }))
        .sort((x, y) => y.s - x.s || x.a.ordre - y.a.ordre)
        .map((x) => x.a);
    }
    const max = q ? 120 : 60;
    $("#csr-etat").textContent = q
      ? res.length ? `${res.length} article${res.length > 1 ? "s" : ""}${res.length > max ? ` (les ${max} plus pertinents)` : ""}` : "Aucun article ne correspond. Essayez un autre mot ou un numéro d'article."
      : `${etat.csr.length} articles. Cherchez par numéro ou par mot-clé.`;
    $("#csr-liste").innerHTML = res.slice(0, max).map((a) => `
      <li><button data-no="${esc(a.numero)}">
        <span class="no-art">${esc(a.numero)}${estFavori(etat.loi, a.numero) ? `<i class="etoile" aria-label="Favori">★</i>` : ""}</span>
        <span class="extrait-bloc"><small>${esc(a.section || a.chapitre || a.titre || "")}</small><span class="extrait">${surligner(extrait(a, termes), termes)}</span>${sanctions && sanctions.map.has(a.numero) ? `<span class="art-amende">Amende ${esc(fmtAmende(sanctions.map.get(a.numero).slice().sort((x, y) => y.max - x.max)[0]))}${sanctions.map.get(a.numero).length > 1 ? " (selon le cas)" : ""}</span>` : ""}${pointsDe(a.numero).length ? `<span class="art-points">${esc(resumePoints(pointsDe(a.numero)))}</span>` : ""}</span>
      </button></li>`).join("");
    $$("#csr-liste button").forEach((b) => b.addEventListener("click", () => ouvrirArticle(etat.csr.find((a) => a.numero === b.dataset.no), termes)));
    rendreRecents();
  }

  function marquerEtoiles() {
    $$("#csr-liste button[data-no]").forEach((b) => {
      const no = $(".no-art", b), oui = estFavori(etat.loi, b.dataset.no), e = $(".etoile", no);
      if (oui && !e) no.insertAdjacentHTML("beforeend", `<i class="etoile" aria-label="Favori">★</i>`);
      if (!oui && e) e.remove();
    });
  }
  // Codification : chaque alinéa, paragraphe (1°) et sous-paragraphe (a)) reçoit sa référence (ex. « CSR 328 al. 1 par. 4° »)
  const LOIS_QC = new Set(["csr", "vhr", "transport", "assurance"]);
  function decouperArticle(texte) {
    const unites = []; let al = 0, par = null;
    for (const ligne of texte.split("\n")) {
      const mp = ligne.match(/^(\d+(?:\.\d+)*)°\s*/), ms = ligne.match(/^([a-z](?:\.\d+)?)\)\s*/);
      if (mp) { if (!al) al = 1; par = mp[1]; unites.push({ niv: "par", ref: `al. ${al} par. ${par}°`, court: `${par}°`, texte: ligne }); }
      else if (ms && par) unites.push({ niv: "spar", ref: `al. ${al} par. ${par}° s.-par. ${ms[1]})`, court: `${ms[1]})`, texte: ligne });
      else { al += 1; par = null; unites.push({ niv: "al", ref: `al. ${al}`, court: `al. ${al}`, texte: ligne }); }
    }
    // Article d'un seul alinéa, sans paragraphe : la référence est l'article lui-même
    if (unites.length === 1) { unites[0].ref = ""; unites[0].court = ""; }
    return unites;
  }
  const refComplete = (loi, no, ref) => `${loi.court} ${no}${ref ? " " + ref : ""}`;
  function rendreTexteArticle(a, termes) {
    const loi = loiCourante();
    if (!LOIS_QC.has(etat.loi)) return `<div class="texte">${lierRenvois(surligner(a.texte, termes), a.numero)}</div>`;
    const u = decouperArticle(a.texte);
    return `<div class="texte texte-code">${u.map((x) => `<p class="u u-${x.niv}">${x.court ? `<button type="button" class="code-ref" data-ref="${esc(refComplete(loi, a.numero, x.ref))}" title="Copier ${esc(refComplete(loi, a.numero, x.ref))}">${esc(x.court)}</button>` : ""}<span>${lierRenvois(surligner(x.niv === "al" ? x.texte : x.texte.replace(/^(\d+(?:\.\d+)*°|[a-z](?:\.\d+)?\))\s*/, ""), termes), a.numero)}</span></p>`).join("")}</div>
      <p class="aide code-aide">Touchez une référence (al., 1°, a)) pour copier la codification complète, par exemple « ${esc(refComplete(loi, a.numero, (u.find((x) => x.niv === "par") || u[0]).ref))} ».</p>`;
  }
  // Renvois « l'article 397 » : touchez pour ouvrir l'article dans la même loi
  function lierRenvois(html, courant) {
    if (!etat.csr || !etat.csr.length) return html;
    const existe = new Set(etat.csr.map((x) => x.numero));
    // Pas de lien quand le renvoi vise une autre loi (« l'article 254 du Code criminel », « de la Loi sur… »)
    return html.replace(/(articles?\s+)((?:\d+(?:\.\d+)*(?:\s*(?:,|à|ou|et)\s*(?=\d))?)+)(?![\d°])/g, (tout, mot, liste, pos, src) =>
      /^\s*(?:de la|du(?! présent)|de l[’']|des)\s/.test(src.slice(pos + tout.length)) ? tout : mot + liste.replace(/\d+(?:\.\d+)*/g, (n) => (existe.has(n) && n !== courant ? `<button type="button" class="renvoi" data-renvoi="${n}">${n}</button>` : n)));
  }
  function blocSanctions(no) {
    if (!sanctions) return "";
    const ordreArt = (n) => { const x = etat.csr.find((y) => y.numero === n); return x ? (x.ordre ?? 0) : 1e9; };
    const l = sanctions.map.get(no) || [], visees = [...(sanctions.inverse.get(no) || [])].sort((x, y) => ordreArt(x) - ordreArt(y));
    const vit = ARTICLES_VITESSE.has(no), pts = pointsDe(no);
    if (!l.length && !visees.length && !vit && !pts.length) return "";
    const blocPoints = pts.length ? `<h4>Points d'inaptitude</h4><ul class="art-pts">${pts.map((e) => `<li>${e.points ? `<b>${e.points} point${e.points > 1 ? "s" : ""}</b> · ` : ""}${esc(e.description)} <small>(annexe, n° ${esc(e.no)}${e.imputabilite ? ` · sanction : art. ${esc(e.imputabilite)}` : ""})</small>${e.paliers ? `<table class="art-paliers"><tbody>${e.paliers.map((x) => `<tr><td>${esc(x.exces)}</td><td><b>${x.points}</b>${x.plus ? ` <small>${esc(x.plus)}</small>` : ""}</td></tr>`).join("")}</tbody></table>` : ""}</li>`).join("")}</ul>` : "";
    return `<section class="art-sanctions">
      ${blocPoints}
      ${l.length ? `<h4>Amende prévue</h4><ul>${l.map((x) => `<li><b>${esc(fmtAmende(x))}</b>${x.qui ? ` <small>${esc(x.qui)}</small>` : ""} · <button type="button" class="renvoi" data-renvoi="${esc(x.art)}">art. ${esc(x.art)}</button></li>`).join("")}</ul>` : ""}
      ${visees.length ? `<h4>Cet article fixe l'amende pour</h4><p class="art-visees">${visees.slice(0, 60).map((n) => `<button type="button" class="renvoi" data-renvoi="${esc(n)}">${esc(n)}</button>`).join(" ")}${visees.length > 60 ? " …" : ""}</p>` : ""}
      ${vit ? `<p><button type="button" class="btn-secondaire" data-aller-vitesse>Calculer l'amende et les points d'un excès de vitesse ›</button></p>` : ""}
      <p class="aide">${l.length ? "Amendes repérées automatiquement dans le texte du CSR : lisez l'article de sanction pour les précisions (récidive, catégorie de véhicule). Les frais et la contribution s'ajoutent (onglet Frais judiciaires). " : ""}${pts.length ? "Points : table de l'annexe du Règlement sur les points d'inaptitude (C-24.2, r. 37). " : ""}Les textes officiels et la SAAQ font foi.</p>
    </section>`;
  }
  function ouvrirArticle(a, termes = []) {
    if (!a) return;
    const el = $("#csr-article");
    const loi = loiCourante();
    el.innerHTML = `
      <p class="fil">${esc([a.titre, a.chapitre, a.section].filter(Boolean).join(" › "))}</p>
      <h3>${esc(a.numero)}</h3>
      ${rendreTexteArticle(a, termes)}
      ${blocSanctions(a.numero)}
      <div class="outils-art">
        <button class="btn-secondaire btn-favori" data-favori aria-pressed="${estFavori(etat.loi, a.numero)}">${ETOILE}<span>${estFavori(etat.loi, a.numero) ? "Dans mes favoris" : "Ajouter aux favoris"}</span></button>
        <button class="btn-secondaire" data-copier>Copier le texte</button>
        <a class="btn-secondaire" href="${esc(loi.lien(a.numero))}" target="_blank" rel="noopener">Texte officiel (${loi.site})</a>
        <button class="btn-secondaire" data-prec>‹ Précédent</button>
        <button class="btn-secondaire" data-suiv>Suivant ›</button>
      </div>`;
    el.hidden = false;
    $(".csr-corps").classList.add("avec-article");
    $$("#csr-liste button").forEach((b) => b.setAttribute("aria-current", String(b.dataset.no === a.numero)));
    const i = etat.csr.indexOf(a);
    noterRecent(a.numero);
    $$("[data-ref]", el).forEach((r) => r.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(r.dataset.ref); toast(`Copié : ${r.dataset.ref}`); } catch { toast(r.dataset.ref); }
    }));
    $$("[data-renvoi]", el).forEach((r) => r.addEventListener("click", () => ouvrirArticle(etat.csr.find((x) => x.numero === r.dataset.renvoi))));
    const bv = $("[data-aller-vitesse]", el); if (bv) bv.addEventListener("click", () => { ongletLois("vitesse"); $("#vue-csr").scrollIntoView({ block: "start" }); });
    const sanc = sanctions && sanctions.map.get(a.numero);
    $("[data-copier]", el).addEventListener("click", () => copier(`${loi.court}, art. ${a.numero}\n${a.texte}${sanc ? "\n\nAmende : " + sanc.map((x) => `${fmtAmende(x)} (art. ${x.art})`).join("; ") : ""}${pointsDe(a.numero).some((e) => e.points) ? "\nPoints d'inaptitude : " + pointsDe(a.numero).filter((e) => e.points).map((e) => e.points).join(" ou ") : ""}`));
    const loiArt = etat.loi;
    $("[data-favori]", el).addEventListener("click", async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      const oui = await basculerFavori(loiArt, a.numero);
      b.disabled = false; b.setAttribute("aria-pressed", String(oui));
      $("span", b).textContent = oui ? "Dans mes favoris" : "Ajouter aux favoris";
      if (loiArt === etat.loi) marquerEtoiles();
    });
    $("[data-prec]", el).addEventListener("click", () => ouvrirArticle(etat.csr[i - 1], termes));
    $("[data-suiv]", el).addEventListener("click", () => ouvrirArticle(etat.csr[i + 1], termes));
    if (window.innerWidth < 900) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* ---------------- Données géographiques ---------------- */
  const fichiers = {};
  function charger(nom) {
    if (!fichiers[nom]) {
      fichiers[nom] = fetch("data/" + nom, { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error("Fichier de données manquant : " + nom);
        return r.json();
      });
    }
    return fichiers[nom];
  }

  // Point dans polygone (GeoJSON Polygon / MultiPolygon), coordonnées [lon, lat]
  function dansAnneau(x, y, anneau) {
    let dedans = false;
    for (let i = 0, j = anneau.length - 1; i < anneau.length; j = i++) {
      const [xi, yi] = anneau[i], [xj, yj] = anneau[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dedans = !dedans;
    }
    return dedans;
  }
  function dansGeometrie(x, y, g) {
    if (!g) return false;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    return polys.some((p) => dansAnneau(x, y, p[0]) && !p.slice(1).some((trou) => dansAnneau(x, y, trou)));
  }
  function bbox(g) {
    if (g._bb) return g._bb;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    const parcourir = (arr) => { if (typeof arr[0] === "number") { a = Math.min(a, arr[0]); c = Math.max(c, arr[0]); b = Math.min(b, arr[1]); d = Math.max(d, arr[1]); } else arr.forEach(parcourir); };
    parcourir(g.coordinates);
    return (g._bb = [a, b, c, d]);
  }
  function trouverPolygone(fc, x, y) {
    return fc.features.find((f) => { const bb = bbox(f.geometry); return x >= bb[0] && x <= bb[2] && y >= bb[1] && y <= bb[3] && dansGeometrie(x, y, f.geometry); });
  }
  function distanceM(lat1, lon1, lat2, lon2) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function distSegmentM(lat, lon, a, b) {
    // approximation plane locale, suffisante à l'échelle de quelques kilomètres
    const kx = Math.cos((lat * Math.PI) / 180) * 111320, ky = 110540;
    const px = lon * kx, py = lat * ky, ax = a[0] * kx, ay = a[1] * ky, bx = b[0] * kx, by = b[1] * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  const PALETTE = ["#2467C4", "#7B4FC9", "#C2410C", "#0E7C86", "#B5179E", "#3D6B21", "#9A6B00", "#B42318", "#3949AB", "#00796B"];
  function couleurCorps(c) {
    if (!c) return getComputedStyle(document.documentElement).getPropertyValue("--mun").trim() || "#2467C4";
    if (c.couleur) return c.couleur;
    let h = 0;
    for (const ch of c.nom) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
  }

  async function chargerCorps() {
    let data;
    try { data = await charger("corps_police.json"); } catch (e) { console.warn(e); return; }
    etat.corps = data.map((c) => ({ ...c, _munis: new Set((c.municipalites || []).map(norm)) })).sort((x, y) => x.nom.localeCompare(y.nom, "fr"));
    if (etat.vue === "corps") rendreCorps();
    if (etat.couches && etat.couches.mun) restylerMunicipal();
  }

  const corpsPourMunicipalite = (nom) => etat.corps.find((c) => c._munis.has(norm(nom)));

  async function identifier(lat, lon) {
    const [mun, postes, aut, rep] = await Promise.all([
      charger("municipalites_hors_sq.geojson"), charger("sq_postes.geojson"), charger("sq_autoroutier.geojson"), charger("reperes.json"),
    ]);
    const res = { lat, lon };
    try {
      const toutes = await charger("municipalites.geojson");
      const f = trouverPolygone(toutes, lon, lat);
      if (f) res.muni = f.properties;
    } catch { /* fichier pas encore généré */ }
    const fm = trouverPolygone(mun, lon, lat);
    if (fm) {
      const c = corpsPourMunicipalite(fm.properties.nom);
      res.corps = c ? { nom: c.nom, type: c.type, telephone: c.telephone, couleur: couleurCorps(c) } : { nom: "Corps de police municipal ou autochtone", type: "municipal", inconnu: true, couleur: couleurCorps(null) };
      res.municipalite = fm.properties;
    } else {
      const fp = trouverPolygone(postes, lon, lat);
      if (fp) res.sq = fp.properties;
    }
    // Patrouille autoroutière à moins de 250 m
    let meilleure = null;
    for (const f of aut.features) {
      const bb = bbox(f.geometry);
      if (lon < bb[0] - 0.01 || lon > bb[2] + 0.01 || lat < bb[1] - 0.01 || lat > bb[3] + 0.01) continue;
      const lignes = f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const l of lignes) for (let i = 1; i < l.length; i++) {
        const d = distSegmentM(lat, lon, l[i - 1], l[i]);
        if (!meilleure || d < meilleure.d) meilleure = { d, p: f.properties };
      }
    }
    if (meilleure && meilleure.d < 250) res.autoroutier = meilleure.p;
    // Borne la plus proche
    let proche = null;
    for (const r of rep.reperes) {
      if (Math.abs(r[4] - lat) > 0.1 || Math.abs(r[3] - lon) > 0.15) continue;
      const d = distanceM(lat, lon, r[4], r[3]);
      if (!proche || d < proche.d) proche = { d, r };
    }
    if (proche && proche.d < 5000) {
      // Kilomètre estimé entre les deux bornes voisines de la même route et de la même direction
      let voisine = null;
      for (const r of rep.reperes) {
        if (r === proche.r || r[0] !== proche.r[0] || r[2] !== proche.r[2] || r[1] === proche.r[1]) continue;
        if (Math.abs(r[4] - lat) > 0.03 || Math.abs(r[3] - lon) > 0.04) continue;
        const d = distanceM(lat, lon, r[4], r[3]);
        if (d < 1500 && (!voisine || d < voisine.d)) voisine = { d, r };
      }
      proche.kmEstime = voisine ? proche.r[1] + (voisine.r[1] - proche.r[1]) * (proche.d / (proche.d + voisine.d)) : proche.r[1];
      res.borne = proche;
    }
    return res;
  }

  function nomRoute(no, rep) {
    const autoroute = no < 100 || (no >= 400 && no < 1000);
    let n = (rep.routes && rep.routes[String(no)]) || "";
    if (!autoroute && /^autoroute/i.test(n)) n = "route " + no;
    const prefixe = autoroute ? "A-" : "R-";
    return { court: prefixe + no, long: n };
  }

  async function ficheLieu(res, titre) {
    const rep = await charger("reperes.json");
    const lignes = [];
    // Sur une route numérotée : le repère kilométrique en premier, bien visible
    let repere = "";
    if (res.borne && (res.autoroutier || res.borne.d <= 400)) {
      const [no, , dir] = res.borne.r;
      const nr = nomRoute(no, rep);
      const k = res.borne.kmEstime;
      repere = `<div class="repere-km"><span class="repere-route">${esc(nr.court)}</span><span class="repere-val"><small>Kilomètre</small><b>${esc((Math.round(k * 10) / 10).toLocaleString("fr-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 }))}</b></span>${dir ? `<span class="repere-dir"><small>Direction</small><b>${esc(dirNom(dir))}</b></span>` : ""}${nr.long ? `<small class="repere-nom">${esc(nr.long)}</small>` : ""}</div>`;
    }
    lignes.push(["Adresse", `<span class="adresse-lieu" data-adresse-lieu>Recherche de l'adresse…</span>`]);
    if (res.corps) {
      lignes.push(["Corps de police", `<span class="etiquette-corps" style="--c:${res.corps.couleur}">${esc(res.corps.nom)}</span>${res.corps.inconnu ? `<br><small>Municipalité non desservie par la SQ. Ajoutez le corps de police dans Admin.</small>` : ""}${res.corps.telephone ? `<br><span class="ref">${esc(res.corps.telephone)}</span>` : ""}`]);
      if (!res.muni) lignes.push(["Municipalité", esc(res.municipalite.nom) + (res.municipalite.mrc ? `<br><small>${esc(res.municipalite.mrc)}</small>` : "")]);
    } else if (res.sq) {
      lignes.push(["Corps de police", `<span class="etiquette-corps" style="--c:var(--sq)">Sûreté du Québec</span>`]);
      lignes.push(["Poste", esc(res.sq.NOM_UNIT)]);
      lignes.push(["Centre de services", esc(res.sq.NOM_CS)]);
      lignes.push(["Région / district", esc(res.sq.NOM_REG + (res.sq.NOM_DIST && res.sq.NOM_DIST !== "s.o." ? " · " + res.sq.NOM_DIST : ""))]);
    } else {
      lignes.push(["Corps de police", "Hors des territoires connus (plan d'eau, terres non organisées ou limite de données)."]);
    }
    if (res.muni) {
      lignes.push(["Code municipal", `<span class="code-mun">${esc(res.muni.code)}</span> <button class="lien" data-copier-code="${esc(res.muni.code)}">Copier</button>`]);
      lignes.push(["Municipalité", esc(res.muni.nom) + `<br><small>${esc([res.muni.mrc, res.muni.region].filter(Boolean).join(" · "))}</small>`]);
      try {
        const dj = await charger("districts_judiciaires.json");
        const d = dj[String(res.muni.code).padStart(5, "0")];
        if (d) lignes.push(["District judiciaire", esc(d)]);
      } catch { /* facultatif */ }
    }
    if (res.autoroutier) lignes.push(["Autoroute", `Patrouille : ${esc(res.autoroutier.NOM_UNIT)}`]);
    if (res.borne) {
      const [no, km, dir, , , muni] = res.borne.r;
      const nr = nomRoute(no, rep);
      lignes.push(["Borne proche", `<span class="borne"><small>${esc(nr.court)}</small><b>${km % 1 ? km.toFixed(1) : km}</b></span> ${dir ? esc(dirNom(dir)) + " · " : ""}${Math.round(res.borne.d)} m${nr.long ? `<br><small>${esc(nr.long)}${muni ? " · " + esc(muni) : ""}</small>` : ""}`]);
    }
    lignes.push(["Coordonnées", `<span class="ref">${res.lat.toFixed(5)}, ${res.lon.toFixed(5)}</span>`]);
    const f = $("#fiche-lieu");
    ficheSimple(f, res, titre, lignes, rep); return; // fiche simple pour tout le monde (10 décembre 2026)
    f.innerHTML = `<button class="btn-icone fermer" aria-label="Fermer">✕</button>
      <h4>${esc(titre || "Ce point")}</h4>
      ${repere}
      ${lignes.map(([a, b]) => `<div class="ligne-info"><span>${a}</span><span>${b}</span></div>`).join("")}
      ${liensAller(res.lat, res.lon)}
      <div class="fiche-actions"><button class="lien" data-copier-pos>Copier la position</button><button class="lien" data-partager-pos>Partager ce point</button></div>`;
    f.hidden = false;
    $(".fermer", f).addEventListener("click", () => (f.hidden = true));
    $("[data-copier-pos]", f).addEventListener("click", () => copier(`${res.lat.toFixed(5)}, ${res.lon.toFixed(5)}`));
    $("[data-partager-pos]", f).addEventListener("click", () => partagerPoint(res.lat, res.lon, titre));
    $$("[data-copier-code]", f).forEach((b) => b.addEventListener("click", () => copier(b.dataset.copierCode)));
    // Adresse complète avec code postal (arrive après coup)
    const cible = $("[data-adresse-lieu]", f);
    adresseComplete(res.lat, res.lon).then((a) => {
      if (!cible.isConnected) return;
      if (!a || !a.complet) { cible.textContent = "Aucune adresse civique à cet endroit"; return; }
      cible.innerHTML = `${esc(a.rue || "")}${a.rue ? "<br>" : ""}${esc([a.ville, a.province ? `(${a.province})` : ""].filter(Boolean).join(" "))}${a.cp ? `<br><b class="code-postal">${esc(a.cp)}</b>` : ""} <button class="lien" data-copier-adr>Copier</button>`;
      $("[data-copier-adr]", cible).addEventListener("click", () => copier(a.complet));
    }).catch(() => { if (cible.isConnected) cible.textContent = "Adresse non disponible pour le moment"; });
  }
  // Fiche simple (pour tous) : le kilomètre en gros comme un panneau, le corps et le poste, la municipalité
  // et son code, trois gros boutons; tout le reste sous « Plus de détails »
  function ficheSimple(f, res, titre, lignes, rep) {
    // Coordonnées inversées (longitude, latitude), comme demandé pour la billetterie
    const bera = `${res.lon.toFixed(6)}, ${res.lat.toFixed(6)}`;
    lignes = [...lignes, ["BERA", `<span class="ref">${esc(bera)}</span> <button class="lien" data-copier-code="${esc(bera)}">Copier</button>`]];
    let tete = `<h4 class="fs-titre">${esc(titre || "Ce point")}</h4>`, resume = "";
    if (res.borne && (res.autoroutier || res.borne.d <= 400)) {
      const [no, , dir] = res.borne.r, nr = nomRoute(no, rep), k = Math.round(res.borne.kmEstime * 10) / 10;
      const kmTxt = k % 1 ? k.toLocaleString("fr-CA", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : String(k);
      // même panneau vert que les bornes kilométriques (route en haut, kilomètre en gros)
      tete = `<div class="fs-tete"><span class="borne fs-borne"><small>${esc(nr.court)}</small><b>${esc(kmTxt)}</b></span>${dir ? `<span class="fs-dir"><small>Direction</small><b>${esc(dirNom(dir))}</b></span>` : ""}</div>${nr.long ? `<p class="fs-nom">${esc(nr.long)}</p>` : ""}`;
      resume = `${nr.court} km ${kmTxt}${dir ? " direction " + dirNom(dir) : ""}`;
    }
    const corps = res.corps ? { nom: res.corps.nom, c: res.corps.couleur } : res.sq ? { nom: "Sûreté du Québec", c: "var(--sq)", poste: res.sq.NOM_UNIT } : null;
    const muni = res.muni ? res.muni : res.municipalite ? { nom: res.municipalite.nom } : null;
    resume = [resume, muni ? `${muni.nom}${muni.code ? ` (${muni.code})` : ""}` : "", `${res.lat.toFixed(5)}, ${res.lon.toFixed(5)}`].filter(Boolean).join(" · ");
    const ll = `${(+res.lat).toFixed(6)},${(+res.lon).toFixed(6)}`;
    f.innerHTML = `<button class="btn-icone fermer" aria-label="Fermer">✕</button>${tete}
      ${corps ? `<div class="fs-corps"><i style="background:${corps.c}"></i><span>${esc(corps.nom)}${corps.poste ? ` · ${esc(corps.poste)}` : ""}</span></div>` : `<div class="fs-corps"><span>Hors des territoires connus</span></div>`}
      ${muni ? `<div class="fs-muni"><span>${esc(muni.nom)}</span>${muni.code ? `<button type="button" class="fs-code" data-copier-code="${esc(muni.code)}">${esc(muni.code)} · copier</button>` : ""}</div>` : ""}
      <div class="fs-muni fs-coord"><span>BERA</span><button type="button" class="fs-code" data-copier-code="${esc(bera)}">${esc(bera)} · copier</button></div>
      <div class="fs-actions"><button type="button" class="fs-btn fort" data-fs-aller>Y aller</button><button type="button" class="fs-btn" data-fs-copier>Copier</button><button type="button" class="fs-btn" data-fs-partager>Partager</button></div>
      <div class="fs-aller" hidden><a href="https://maps.apple.com/?daddr=${ll}&dirflg=d" target="_blank" rel="noopener">Plans</a><a href="https://www.google.com/maps/dir/?api=1&destination=${ll}" target="_blank" rel="noopener">Google Maps</a><a href="https://waze.com/ul?ll=${ll}&navigate=yes" target="_blank" rel="noopener">Waze</a></div>
      <details class="fs-details"><summary>Plus de détails</summary>${lignes.map(([a2, b]) => `<div class="ligne-info"><span>${a2}</span><span>${b}</span></div>`).join("")}</details>`;
    f.hidden = false;
    $(".fermer", f).addEventListener("click", () => (f.hidden = true));
    $("[data-fs-aller]", f).addEventListener("click", () => { const z = $(".fs-aller", f); z.hidden = !z.hidden; });
    $("[data-fs-copier]", f).addEventListener("click", () => copier(resume));
    $("[data-fs-partager]", f).addEventListener("click", () => partagerPoint(res.lat, res.lon, titre));
    $$("[data-copier-code]", f).forEach((b) => b.addEventListener("click", () => copier(b.dataset.copierCode)));
    const cible = $("[data-adresse-lieu]", f);
    if (cible) adresseComplete(res.lat, res.lon).then((a) => {
      if (!cible.isConnected) return;
      if (!a || !a.complet) { cible.textContent = "Aucune adresse civique à cet endroit"; return; }
      cible.innerHTML = `${esc(a.rue || "")}${a.rue ? "<br>" : ""}${esc([a.ville, a.province ? `(${a.province})` : ""].filter(Boolean).join(" "))}${a.cp ? `<br><b class="code-postal">${esc(a.cp)}</b>` : ""} <button class="lien" data-copier-adr>Copier</button>`;
      $("[data-copier-adr]", cible).addEventListener("click", () => copier(a.complet));
    }).catch(() => { if (cible.isConnected) cible.textContent = "Adresse non disponible pour le moment"; });
  }
  // « Y aller » : itinéraire dans Plans (Apple), Google Maps ou Waze
  const liensAller = (lat, lon) => {
    const ll = `${(+lat).toFixed(6)},${(+lon).toFixed(6)}`;
    return `<div class="aller"><span>Y aller</span><a href="https://maps.apple.com/?daddr=${ll}&dirflg=d" target="_blank" rel="noopener">Plans</a><a href="https://www.google.com/maps/dir/?api=1&destination=${ll}" target="_blank" rel="noopener">Google Maps</a><a href="https://waze.com/ul?ll=${ll}&navigate=yes" target="_blank" rel="noopener">Waze</a></div>`;
  };
  // Partager un point : lien vers la carte de Police Management (le collègue doit être connecté)
  async function partagerPoint(lat, lon, titre) {
    const url = `${location.origin}${location.pathname}#carte@${(+lat).toFixed(5)},${(+lon).toFixed(5)}`;
    const texte = `${titre || "Point"} — Police Management`;
    if (navigator.share) { try { await navigator.share({ title: texte, text: texte, url }); return; } catch (e) { if (e && e.name === "AbortError") return; } }
    copier(url);
  }
  const dirNom = (d) => ({ N: "Nord", S: "Sud", E: "Est", O: "Ouest" }[d] || d);

  /* ---------------- Carte ---------------- */
  function initCarte() {
    if (etat.carte) { setTimeout(() => etat.carte.invalidateSize(), 50); return; }
    const carte = (etat.carte = L.map("carte", { zoomControl: false, preferCanvas: true }).setView([46.9, -71.8], 6));
    $("#carte").classList.toggle("carte-apple", !!L.apple);
    L.control.zoom({ position: "bottomright" }).addTo(carte);
    // Fonds : plan OpenStreetMap (assombri en thème foncé) ou imagerie satellite Esri avec noms de routes et de lieux
    const fonds = {
      plan: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap", className: "tuiles-plan" }),
      satellite: L.layerGroup([
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagerie © Esri, Maxar, Earthstar Geographics" }),
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, opacity: 0.9 }),
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19 }),
      ]),
    };
    let fond = (() => { try { return localStorage.getItem("pm-fond") === "satellite" ? "satellite" : "plan"; } catch { return "plan"; } })();
    const choisirFond = (f) => {
      if (carte.definirFond) carte.definirFond(f); // Apple Plans : plan standard ou satellite avec routes
      else Object.entries(fonds).forEach(([k, c]) => (k === f ? c.addTo(carte) : carte.removeLayer(c)));
      fond = f;
      $$("[data-fond]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.fond === f)));
      $("#carte").classList.toggle("fond-satellite", f === "satellite");
      try { localStorage.setItem("pm-fond", f); } catch { /* facultatif */ }
    };
    choisirFond(fond);
    $$("[data-fond]").forEach((b) => b.addEventListener("click", () => choisirFond(b.dataset.fond)));
    const rendu = L.canvas({ padding: 0.3 });
    etat.couches = {};

    charger("sq_postes.geojson").then((fc) => {
      const sq = getComputedStyle(document.documentElement).getPropertyValue("--sq").trim();
      etat.couches.sq = L.geoJSON(fc, {
        renderer: rendu, interactive: false,
        style: { color: sq, weight: 1.2, fillColor: sq, fillOpacity: 0.07 },
      });
      if ($("#c-sq").checked) etat.couches.sq.addTo(carte).bringToBack();
    }).catch((e) => toast(e.message));

    charger("municipalites_hors_sq.geojson").then((fc) => {
      etat.couches.mun = L.geoJSON(fc, { renderer: rendu, interactive: false, style: styleMunicipal });
      if ($("#c-mun").checked) etat.couches.mun.addTo(carte);
    }).catch((e) => toast(e.message));

    charger("sq_autoroutier.geojson").then((fc) => {
      etat.couches.aut = L.geoJSON(fc, { renderer: rendu, interactive: false, style: { color: "#F2B33D", weight: 3, opacity: 0.7 } });
      if ($("#c-aut").checked) etat.couches.aut.addTo(carte);
    }).catch(() => {});

    charger("sq_bureaux.geojson").then((fc) => {
      etat.couches.bur = L.geoJSON(fc, {
        pointToLayer: (f, ll) => L.circleMarker(ll, { renderer: rendu, radius: 6, color: "#fff", weight: 2, fillColor: "#C62F3A", fillOpacity: 1 }),
        onEachFeature: (f, l) => l.bindPopup(() => `<div class="popup-poste"><b>${esc(f.properties.NOM_ENT)}</b><span>${esc(f.properties.ADRESSE)}, ${esc(f.properties.MUNICIPALITE)} ${esc(f.properties.CODE_POST)}</span>${liensAller(f.geometry.coordinates[1], f.geometry.coordinates[0])}</div>`),
      });
      if ($("#c-bur").checked) etat.couches.bur.addTo(carte);
    }).catch(() => {});

    etat.couches.sorties = L.tileLayer.wms("https://ws.mapserver.transports.gouv.qc.ca/swtq", {
      layers: "sortie_aut", format: "image/png", transparent: true, version: "1.3.0", minZoom: 10, attribution: "MTMD",
    });

    // Limites municipales avec nom et code (chargées à la demande)
    etat.couches.limites = L.layerGroup();
    etat.couches.etiquettes = L.layerGroup();
    const fg = () => getComputedStyle(document.documentElement).getPropertyValue("--fg-doux").trim() || "#556479";
    const chargerLimites = async () => {
      if (etat.couches.limites.getLayers().length) return;
      try {
        const fc = await charger("municipalites.geojson");
        L.geoJSON(fc, { renderer: rendu, interactive: false, style: { color: fg(), weight: 1, opacity: 0.8, fill: false, dashArray: "3 3" } }).addTo(etat.couches.limites);
      } catch { toast("Les limites municipales seront offertes après la prochaine mise à jour des données"); }
    };
    const dessinerEtiquettes = async () => {
      const g = etat.couches.etiquettes;
      g.clearLayers();
      if (!$("#c-limites").checked || carte.getZoom() < 11) return;
      const idx = await charger("municipalites.json");
      const b = carte.getBounds();
      let n = 0;
      for (const m of idx.municipalites) {
        if (m[4] < b.getSouth() || m[4] > b.getNorth() || m[3] < b.getWest() || m[3] > b.getEast() || /^TNO aquatique/.test(m[0])) continue;
        if (++n > 300) break;
        L.marker([m[4], m[3]], { interactive: false, icon: L.divIcon({ className: "etiquette-mun", html: `<b>${esc(m[0])}</b><span>${esc(m[1])}</span>`, iconSize: null }) }).addTo(g);
      }
    };
    carte.on("moveend zoomend", dessinerEtiquettes);

    // Caméras de circulation du MTMD
    etat.couches.cam = L.layerGroup();
    const chargerCameras = async () => {
      if (etat.couches.cam.getLayers().length) return;
      try {
        const fc = await charger("cameras.geojson");
        L.geoJSON(fc, {
          pointToLayer: (f, ll) => L.marker(ll, { icon: L.divIcon({ className: "icone-camera", html: "", iconSize: [22, 22] }), title: champCamera(f.properties).nom }),
          onEachFeature: (f, l) => l.bindPopup(() => popupCamera(f.properties), { maxWidth: 340, minWidth: 260 }),
        }).addTo(etat.couches.cam);
      } catch { toast("Les caméras seront offertes après la prochaine mise à jour des données"); }
    };

    // Les caméras s'affichent seulement quand on est assez proche (sinon des centaines d'icônes se chevauchent)
    let camAff = false;
    const majCameras = () => {
      const voulu = $("#c-cam").checked && carte.getZoom() >= 11;
      if (voulu && !camAff) { chargerCameras(); etat.couches.cam.addTo(carte); camAff = true; }
      else if (!voulu && camAff) { carte.removeLayer(etat.couches.cam); camAff = false; }
      if ($("#c-cam").checked && carte.getZoom() < 11 && !majCameras.avisé) { majCameras.avisé = true; toast("Approchez la carte pour voir les caméras"); }
    };
    carte.on("zoomend", majCameras);
    // Bornes kilométriques dessinées à partir du fichier local
    etat.couches.km = L.layerGroup().addTo(carte);
    // On garde les bornes déjà affichées et on n'ajoute ou retire que la différence (beaucoup plus fluide en déplaçant la carte)
    const bornesAff = new Map();
    const dessinerBornes = async () => {
      const g = etat.couches.km;
      if (!$("#c-km").checked || carte.getZoom() < 11) { g.clearLayers(); bornesAff.clear(); return; }
      const rep = await charger("reperes.json");
      const b = carte.getBounds().pad(0.1);
      const z = carte.getZoom(), etiquette = z >= 14;
      const max = L.apple ? 700 : 1500;
      const voulues = new Map();
      for (const r of rep.reperes) {
        if (r[4] < b.getSouth() || r[4] > b.getNorth() || r[3] < b.getWest() || r[3] > b.getEast()) continue;
        if (z < 13 && r[1] % 5 !== 0) continue;
        if (voulues.size >= max) break;
        voulues.set(`${r[0]}|${r[1]}|${r[2]}|${etiquette ? 1 : 0}`, r);
      }
      for (const [k, l] of bornesAff) if (!voulues.has(k)) { g.removeLayer(l); bornesAff.delete(k); }
      const nouvelles = [];
      for (const [k, r] of voulues) {
        if (bornesAff.has(k)) continue;
        const nr = nomRoute(r[0], rep);
        const titre = `${nr.court} · km ${r[1]}${r[2] ? " " + dirNom(r[2]) : ""}`;
        const l = etiquette
          ? L.marker([r[4], r[3]], { icon: L.divIcon({ className: "icone-borne", html: String(r[1]), iconSize: [34, 20] }), title: titre })
          : L.circleMarker([r[4], r[3]], { renderer: rendu, radius: 4, color: "#fff", weight: 1.5, fillColor: "#1F7A3A", fillOpacity: 1 }).bindTooltip(titre);
        bornesAff.set(k, l); nouvelles.push(l);
      }
      if (nouvelles.length && g.addLayers) g.addLayers(nouvelles); else nouvelles.forEach((l) => l.addTo(g));
    };
    carte.on("moveend zoomend", dessinerBornes);

    const bascule = (id, cle, versArriere) => $(id).addEventListener("change", (e) => {
      const c = etat.couches[cle];
      if (cle === "km") return dessinerBornes();
      if (cle === "limites") {
        if (e.target.checked) { chargerLimites(); etat.couches.limites.addTo(carte); etat.couches.etiquettes.addTo(carte); dessinerEtiquettes(); }
        else { carte.removeLayer(etat.couches.limites); carte.removeLayer(etat.couches.etiquettes); }
        return;
      }
      if (cle === "cam") { majCameras(); return; }
      if (!c) return;
      e.target.checked ? (c.addTo(carte), versArriere && c.bringToBack && c.bringToBack()) : carte.removeLayer(c);
    });
    // Autres postes de police (municipaux, GRC, autochtones…) — OpenStreetMap, filtrés au Québec
    etat.couches.autres = L.layerGroup();
    const chargerAutres = async () => {
      if (etat.couches.autres.getLayers().length) return;
      const fc = await charger("postes_autres.geojson");
      L.geoJSON(fc, {
        pointToLayer: (f, ll) => L.marker(ll, { icon: L.divIcon({ className: "icone-poste-autre", html: "", iconSize: [20, 20] }), title: f.properties.nom }),
        onEachFeature: (f, l) => l.bindPopup(() => {
          const p = f.properties, [lon, lat] = f.geometry.coordinates;
          return `<div class="popup-poste"><b>${esc(p.nom || "Poste de police")}</b>${p.exploitant && p.exploitant !== p.nom ? `<small>${esc(p.exploitant)}</small>` : ""}
            ${p.adresse ? `<span>${esc(p.adresse)}${p.municipalite ? ", " + esc(p.municipalite) : ""}</span>` : ""}
            ${p.telephone ? `<a href="tel:${esc(p.telephone.replace(/[^+\d]/g, ""))}">${esc(p.telephone)}</a>` : ""}
            ${liensAller(lat, lon)}
            <small class="ref">Source : OpenStreetMap</small></div>`;
        }),
      }).addTo(etat.couches.autres);
    };
    $("#c-autres").addEventListener("change", (e) => { if (e.target.checked) { chargerAutres(); etat.couches.autres.addTo(carte); } else carte.removeLayer(etat.couches.autres); });

    // Entraves et travaux routiers en temps réel (Québec 511, relayés par la fonction trafic-511)
    etat.couches.t511 = L.layerGroup();
    const date511 = (t) => { if (!t) return ""; const d = new Date(t.replace(/\//g, "-").replace(" ", "T")); return isNaN(d) ? t : d.toLocaleString("fr-CA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); };
    const popup511 = (p, ll) => `<div class="popup-poste popup-511"><small class="genre-511 ${p.genre}">${p.genre === "chantier" ? "Travaux routiers" : "Avertissement routier"}${p.route ? " · route " + esc(p.route) : ""}</small>
      <b>${esc(p.titre || p.travaux || "Entrave")}</b>
      ${p.travaux && p.titre ? `<span>${esc(p.travaux)}</span>` : ""}
      ${p.lieu ? `<span>${esc(p.lieu)}</span>` : ""}
      ${p.direction ? `<span>Direction : ${esc(p.direction)}</span>` : ""}
      ${p.municipalite ? `<span>${esc(p.municipalite)}</span>` : ""}
      ${p.cause ? `<span>Cause : ${esc(p.cause)}</span>` : ""}
      ${p.consequence ? `<span>${esc(p.consequence)}</span>` : ""}
      ${p.debut || p.fin ? `<small>Du ${esc(date511(p.debut))} au ${esc(date511(p.fin))}</small>` : ""}
      ${p.depuis ? `<small>En vigueur depuis ${esc(date511(p.depuis))}${p.duree ? " · durée : " + esc(p.duree) : ""}</small>` : ""}
      ${p.detour ? `<span>Détour : ${esc(p.detour)}</span>` : ""}
      ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">Plus d'information</a>` : ""}
      ${ll ? liensAller(ll.lat, ll.lng) : ""}
      <small class="ref">Source : Québec 511 (MTMD)</small></div>`;
    const charger511 = async () => {
      const { data, error } = await sb.functions.invoke("trafic-511", { method: "GET" });
      if (error || !data || !data.features) { toast("Québec 511 ne répond pas pour le moment. Réessayez plus tard."); return; }
      etat.couches.t511.clearLayers();
      L.geoJSON(data, {
        style: (f) => f.properties.genre === "chantier" ? { color: "#E67E22", weight: 6, opacity: 0.9, dashArray: "8 6" } : { color: f.properties.couleur || "#C62F3A", weight: 7, opacity: 0.95 },
        pointToLayer: (f, ll) => L.marker(ll, { icon: L.divIcon({ className: "icone-511 " + f.properties.genre, html: "!", iconSize: [22, 22] }) }),
        onEachFeature: (f, l) => l.bindPopup(() => popup511(f.properties, l.getLatLng ? l.getLatLng() : l.getBounds().getCenter()), { maxWidth: 320 }),
      }).addTo(etat.couches.t511);
      etat.maj511 = Date.now();
    };
    $("#c-511").addEventListener("change", (e) => {
      if (e.target.checked) { etat.couches.t511.addTo(carte); if (!etat.maj511 || Date.now() - etat.maj511 > 300000) charger511(); }
      else carte.removeLayer(etat.couches.t511);
    });

    // Lieux utiles : urgences et hôpitaux, palais de justice, établissements de détention (OpenStreetMap)
    etat.couches.lieux = L.layerGroup();
    const TYPES_LIEUX = { urgence: ["Urgence", "H"], hopital: ["Hôpital", "H"], justice: ["Palais de justice", "⚖"], detention: ["Établissement de détention", "🔒"] };
    const chargerLieux = async () => {
      if (etat.couches.lieux.getLayers().length) return;
      try {
        const { data, error } = await sb.from("lieux_utiles").select("type, nom, lat, lon, adresse, telephone");
        if (error) throw error;
        for (const { type, nom, lat, lon, adresse, telephone: tel } of data || []) {
          const [libelle, sym] = TYPES_LIEUX[type] || ["Lieu", "•"];
          L.marker([lat, lon], { icon: L.divIcon({ className: "icone-lieu " + type, html: sym, iconSize: [24, 24] }), title: nom })
            .bindPopup(() => `<div class="popup-poste"><small>${esc(libelle)}</small><b>${esc(nom || libelle)}</b>${adresse ? `<span>${esc(adresse)}</span>` : ""}${tel ? `<a href="tel:${esc(tel.replace(/[^+\d]/g, ""))}">${esc(tel)}</a>` : ""}${liensAller(lat, lon)}<small class="ref">Source : OpenStreetMap — vérifiez avant de vous déplacer</small></div>`)
            .addTo(etat.couches.lieux);
        }
      } catch { toast("Les lieux utiles seront offerts après la prochaine mise à jour des données"); }
    };
    $("#c-lieux").addEventListener("change", (e) => { if (e.target.checked) { chargerLieux(); etat.couches.lieux.addTo(carte); } else carte.removeLayer(etat.couches.lieux); });

    // Districts judiciaires : municipalités colorées par district, nom du district au centre
    etat.couches.districts = L.layerGroup();
    const couleurDistrict = (nom) => { let h = 0; for (const c of nom) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h}, 62%, 48%)`; };
    const chargerDistricts = async () => {
      if (etat.couches.districts.getLayers().length) return;
      try {
        const [fc, dj, idx] = await Promise.all([charger("municipalites.geojson"), charger("districts_judiciaires.json"), charger("municipalites.json")]);
        const dist = (code) => dj[String(code).padStart(5, "0")];
        L.geoJSON(fc, {
          renderer: rendu, interactive: false,
          style: (f) => { const d = dist(f.properties.code); return d ? { color: couleurDistrict(d), weight: 0.6, fillColor: couleurDistrict(d), fillOpacity: 0.22 } : { stroke: false, fill: false }; },
        }).addTo(etat.couches.districts);
        const centres = {};
        for (const m of idx.municipalites) { const d = dist(m[1]); if (!d) continue; const c = (centres[d] ||= [0, 0, 0]); c[0] += m[4]; c[1] += m[3]; c[2]++; }
        for (const [d, c] of Object.entries(centres)) {
          L.marker([c[0] / c[2], c[1] / c[2]], { interactive: false, icon: L.divIcon({ className: "etiquette-district", html: `<span style="--c:${couleurDistrict(d)}">${esc(d)}</span>`, iconSize: null }) }).addTo(etat.couches.districts);
        }
      } catch { toast("Districts judiciaires indisponibles pour le moment"); }
    };
    $("#c-districts").addEventListener("change", (e) => { if (e.target.checked) { chargerDistricts(); etat.couches.districts.addTo(carte); } else carte.removeLayer(etat.couches.districts); });

    // Mesurer une distance : chaque toucher ajoute un point
    const mesure = { points: [], ligne: L.polyline([], { color: "#F2B33D", weight: 4, dashArray: "6 6" }), marques: L.layerGroup() };
    const majMesure = () => {
      mesure.ligne.setLatLngs(mesure.points);
      let d = 0; for (let i = 1; i < mesure.points.length; i++) d += carte.distance(mesure.points[i - 1], mesure.points[i]);
      $("#mesure-total").textContent = d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(d < 10000 ? 2 : 1).replace(".", ",")} km`;
      $("#mesure-aide").textContent = mesure.points.length < 2 ? "Touchez la carte pour ajouter des points" : `${mesure.points.length} points · distance totale`;
    };
    const finMesure = (effacer) => {
      etat.modeMesure = false;
      $("#btn-mesure").setAttribute("aria-pressed", "false"); $("#carte").classList.remove("mode-repere");
      if (effacer) { mesure.points = []; mesure.marques.clearLayers(); carte.removeLayer(mesure.ligne); carte.removeLayer(mesure.marques); $("#mesure-boite").hidden = true; }
      else $("#mesure-aide").textContent = "Mesure terminée";
    };
    $("#btn-mesure").addEventListener("click", () => {
      if (etat.modeMesure) return finMesure(true);
      etat.modeRepere = false; $("#btn-repere").setAttribute("aria-pressed", "false");
      etat.modeMesure = true; mesure.points = []; mesure.marques.clearLayers();
      mesure.ligne.addTo(carte); mesure.marques.addTo(carte);
      $("#btn-mesure").setAttribute("aria-pressed", "true"); $("#carte").classList.add("mode-repere");
      $("#mesure-boite").hidden = false; $("#fiche-lieu").hidden = true; majMesure();
    });
    $("#mesure-annuler").addEventListener("click", () => finMesure(true));
    $("#mesure-fin").addEventListener("click", () => finMesure(false));
    etat.ajouterPointMesure = (ll) => {
      mesure.points.push(ll);
      L.circleMarker(ll, { radius: 5, color: "#fff", weight: 2, fillColor: "#F2B33D", fillOpacity: 1 }).addTo(mesure.marques);
      majMesure();
    };

    // Mes repères (privés, enregistrés dans mon compte)
    etat.couches.reperes = L.layerGroup().addTo(carte);
    etat.dessinerReperes = () => {
      const g = etat.couches.reperes; g.clearLayers();
      for (const r of etat.reperes || []) {
        L.marker([r.lat, r.lon], { icon: L.divIcon({ className: "icone-repere", html: "", iconSize: [26, 26], iconAnchor: [13, 24] }), title: r.nom })
          .bindPopup(() => {
            const div = document.createElement("div");
            div.className = "popup-poste";
            div.innerHTML = `<b>${esc(r.nom)}</b>${r.note ? `<span>${esc(r.note)}</span>` : ""}<span class="ref">${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</span>
              ${liensAller(r.lat, r.lon)}
              <button type="button" class="lien rouge" data-suppr>Supprimer ce repère</button>`;
            div.querySelector("[data-suppr]").addEventListener("click", async () => {
              const { error } = await sb.from("reperes_perso").delete().eq("id", r.id);
              if (error) return toast(traduireErreur(error));
              etat.reperes = etat.reperes.filter((x) => x.id !== r.id); etat.dessinerReperes(); toast("Repère supprimé");
            });
            return div;
          }).addTo(g);
      }
    };
    sb.from("reperes_perso").select("*").order("cree_le").then(({ data }) => { etat.reperes = data || []; etat.dessinerReperes(); });
    $("#c-reperes").addEventListener("change", (e) => (e.target.checked ? etat.couches.reperes.addTo(carte) : carte.removeLayer(etat.couches.reperes)));
    etat.modeRepere = false;
    $("#btn-repere").addEventListener("click", () => {
      etat.modeRepere = !etat.modeRepere;
      $("#btn-repere").setAttribute("aria-pressed", String(etat.modeRepere));
      $("#carte").classList.toggle("mode-repere", etat.modeRepere);
      if (etat.modeRepere) toast("Touchez la carte à l'endroit du repère");
    });
    const formRepere = (lat, lon) => {
      const f = $("#fiche-lieu");
      f.innerHTML = `<button class="btn-icone fermer" aria-label="Fermer">✕</button>
        <h4>Nouveau repère</h4>
        <form class="form-repere" novalidate>
          <input name="nom" maxlength="80" placeholder="Nom (ex. Point de contrôle, accès sentier)" required>
          <input name="note" maxlength="500" placeholder="Note (facultatif)">
          <p class="ref">${lat.toFixed(5)}, ${lon.toFixed(5)} · visible par vous seulement</p>
          <button class="btn-principal" type="submit">Enregistrer le repère</button>
        </form>`;
      f.hidden = false;
      $(".fermer", f).addEventListener("click", () => (f.hidden = true));
      setTimeout(() => $("input[name=nom]", f).focus(), 100);
      $("form", f).addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const nom = ev.target.nom.value.trim();
        if (!nom) return ev.target.nom.focus();
        const { data, error } = await sb.from("reperes_perso").insert({ nom, note: ev.target.note.value.trim() || null, lat, lon }).select().single();
        if (error) return toast(traduireErreur(error));
        (etat.reperes = etat.reperes || []).push(data); etat.dessinerReperes();
        f.hidden = true; toast("Repère enregistré");
      });
    };
    etat.formRepere = formRepere;

    bascule("#c-sq", "sq", true); bascule("#c-mun", "mun"); bascule("#c-aut", "aut"); bascule("#c-km", "km"); bascule("#c-sorties", "sorties"); bascule("#c-bur", "bur"); bascule("#c-limites", "limites"); bascule("#c-cam", "cam");
    etat.surligne = L.layerGroup().addTo(carte);
    etat.choixUnitePret = remplirChoixUnite();

    let marqueur;
    etat.placer = async (lat, lon, titre, zoom) => {
      if (marqueur) carte.removeLayer(marqueur);
      marqueur = L.marker([lat, lon]).addTo(carte);
      if (zoom) carte.setView([lat, lon], zoom);
      const res = await identifier(lat, lon);
      ficheLieu(res, titre);
    };
    carte.on("click", (e) => {
      if (etat.modeMesure) return etat.ajouterPointMesure(e.latlng);
      if (etat.modeRepere) {
        etat.modeRepere = false; $("#btn-repere").setAttribute("aria-pressed", "false"); $("#carte").classList.remove("mode-repere");
        return etat.formRepere(e.latlng.lat, e.latlng.lng);
      }
      etat.placer(e.latlng.lat, e.latlng.lng, "Point sélectionné");
    });
    setTimeout(() => carte.invalidateSize(), 50);
  }

  function styleMunicipal(f) {
    const c = corpsPourMunicipalite(f.properties.nom);
    const col = couleurCorps(c);
    return { color: col, weight: 1.2, fillColor: col, fillOpacity: c ? 0.22 : 0.12, dashArray: c ? null : "4 3" };
  }
  function restylerMunicipal() { etat.couches.mun.setStyle(styleMunicipal); }

  /* Caméras : les noms de champs du MTMD sont détectés automatiquement */
  function champCamera(p) {
    p = p || {};
    const no = parseInt(p.NumeroRoute, 10);
    return {
      nom: p.DescriptionLocalisationFr || p.DescriptionLocalisationEn || "Caméra de circulation",
      route: no ? (no < 100 || (no >= 400 && no < 1000) ? "Autoroute " : "Route ") + no : "",
      direction: [p.NomRegionDiffusion, p.NomPosteFrontalier, p.NomPontFrontalier].filter(Boolean).join(" · "),
      image: null,
      video: p.URL_FLUX_DONNEE || null,
      numero: p.NumeroCamera || "",
    };
  }
  function popupCamera(p) {
    const c = champCamera(p);
    const img = c.image ? `${c.image}${c.image.includes("?") ? "&" : "?"}t=${Date.now()}` : null;
    return `<div class="popup-camera">
      <b>${esc(c.nom)}</b>
      ${c.route || c.direction ? `<small>${esc([c.route, c.direction].filter(Boolean).join(" · "))}</small>` : ""}
      ${c.numero ? `<small class="ref">Caméra ${esc(c.numero)}</small>` : ""}
      ${img ? `<img src="${esc(img)}" alt="Image de la caméra" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('small'),{textContent:'Image non disponible pour le moment.'}))">` : ""}
      ${c.video ? `<a href="${esc(c.video)}" target="_blank" rel="noopener">Voir la caméra en direct (Québec 511)</a>` : ""}
    </div>`;
  }

  /* Menu « Poste ou corps de police » : toutes les infos + territoire surligné */
  async function remplirChoixUnite() {
    const sel = $("#choix-unite");
    let bureaux, corps;
    try { [bureaux, corps] = await Promise.all([charger("sq_bureaux.geojson"), charger("corps_police.json")]); }
    catch { return; }
    const groupes = {};
    const ajouter = (g, v, t) => (groupes[g] ||= []).push([v, t]);
    bureaux.features.forEach((f, i) => {
      const p = f.properties, nom = nomBureau(p.NOM_ENT || "");
      if (["Grand quartier général", "District", "Région"].includes(p.CAT_UNIT)) ajouter("SQ — Quartiers généraux", "b:" + i, nom);
      else if (p.CAT_UNIT === "Poste autoroutier") ajouter("SQ — Postes autoroutiers", "b:" + i, nom);
      else ajouter("SQ — " + (p.NOM_REG && p.NOM_REG !== "s.o." ? p.NOM_REG : "Autres postes"), "b:" + i, nom);
    });
    corps.filter((c) => c.type === "municipal").forEach((c) => ajouter("Corps de police municipaux", "c:" + c.nom, c.nom));
    corps.filter((c) => c.type === "autochtone").forEach((c) => ajouter("Corps de police autochtones", "c:" + c.nom, c.nom));
    const ordre = (g) => (g.startsWith("SQ — Quartiers") ? 0 : g.startsWith("SQ — Postes auto") ? 2 : g.startsWith("SQ") ? 1 : g.includes("municipaux") ? 3 : 4);
    sel.innerHTML = `<option value="">Choisir un poste ou un corps de police…</option>` +
      Object.keys(groupes).sort((a, b) => ordre(a) - ordre(b) || a.localeCompare(b, "fr")).map((g) =>
        `<optgroup label="${esc(g)}">${groupes[g].sort((a, b) => a[1].localeCompare(b[1], "fr")).map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</optgroup>`).join("");
  }

  async function afficherUnite(valeur) {
    if (!valeur) return;
    const carte = etat.carte;
    const g = etat.surligne;
    g.clearLayers();
    const style = { color: "#F2B33D", weight: 3, fillColor: "#F2B33D", fillOpacity: 0.18 };
    const lignes = [];
    let titre = "", bornes = null;
    const idx = await charger("municipalites.json");
    const codeDe = (nom, horsSQ = valeur.startsWith("c:")) =>
      (idx.municipalites.find((m) => norm(m[0]) === norm(nom) && (!horsSQ || !m[5])) || idx.municipalites.find((m) => norm(m[0]) === norm(nom)) || [])[1];
    const listeMunis = (noms) => {
      const tri = [...noms].sort((a, b) => a.localeCompare(b, "fr"));
      return `<details><summary>${tri.length} municipalité${tri.length > 1 ? "s" : ""}</summary><ul class="liste-munis">${tri.map((n) => {
        const code = codeDe(n);
        return `<li>${esc(n)}${code ? ` <span class="ref">${esc(code)}</span>` : ""}</li>`;
      }).join("")}</ul></details>`;
    };

    if (valeur.startsWith("b:")) {
      const bureaux = await charger("sq_bureaux.geojson");
      const f = bureaux.features[+valeur.slice(2)];
      const p = f.properties;
      titre = nomBureau(p.NOM_ENT);
      const [lon, lat] = f.geometry.coordinates;
      L.circleMarker([lat, lon], { radius: 9, color: "#fff", weight: 3, fillColor: "#C62F3A", fillOpacity: 1 }).addTo(g);
      bornes = L.latLngBounds([[lat, lon]]);
      lignes.push(["Corps de police", `<span class="etiquette-corps" style="--c:var(--sq)">Sûreté du Québec</span>`]);
      lignes.push(["Type", esc(p.CAT_UNIT || "—")]);
      const adresse = [p.ADRESSE, p.MUNICIPALITE, p.CODE_POST].filter((x) => x && x !== "s.o.").join(", ");
      if (adresse) lignes.push(["Adresse", `${esc(adresse)}<br><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(adresse + ", Québec")}" target="_blank" rel="noopener">Itinéraire</a>`]);
      if (p.CODE_MUN && p.CODE_MUN !== "s.o.") lignes.push(["Code municipal", `<span class="code-mun">${esc(p.CODE_MUN)}</span> <small>(lieu du bureau)</small>`]);
      if (p.NOM_CS && p.NOM_CS !== "s.o.") lignes.push(["Centre de services", esc(p.NOM_CS)]);
      const rd = [p.NOM_REG, p.NOM_DIST].filter((x) => x && x !== "s.o.").join(" · ");
      if (rd) lignes.push(["Région / district", esc(rd)]);
      // Territoire desservi
      const unite = p.NOM_UNIT;
      if (p.CAT_UNIT === "Poste autoroutier") {
        const aut = await charger("sq_autoroutier.geojson");
        const tr = aut.features.filter((x) => x.properties.NOM_UNIT === unite);
        if (tr.length) { const l = L.geoJSON({ type: "FeatureCollection", features: tr }, { style: { color: "#F2B33D", weight: 7, opacity: 0.9 } }).addTo(g); bornes.extend(l.getBounds()); }
        lignes.push(["Territoire", tr.length ? `${tr.length} tronçon${tr.length > 1 ? "s" : ""} d'autoroute (en jaune)` : "—"]);
      } else if (unite) {
        const postes = await charger("sq_postes.geojson");
        const terr = postes.features.filter((x) => x.properties.NOM_UNIT === unite);
        if (terr.length) {
          const l = L.geoJSON({ type: "FeatureCollection", features: terr }, { style }).addTo(g);
          bornes.extend(l.getBounds());
          const munis = idx.municipalites.filter((m) => m[5] && !/^TNO aquatique/.test(m[0]) && terr.some((t) => dansGeometrie(m[3], m[4], t.geometry))).map((m) => m[0]);
          lignes.push(["Territoire", listeMunis(new Set(munis))]);
        }
      }
    } else if (valeur.startsWith("c:")) {
      const c = etat.corps.find((x) => x.nom === valeur.slice(2));
      if (!c) return;
      titre = c.nom;
      lignes.push(["Corps de police", `<span class="etiquette-corps" style="--c:${couleurCorps(c)}">${esc(c.nom)}</span>${c.sigle ? ` <span class="ref">${esc(c.sigle)}</span>` : ""}`]);
      lignes.push(["Type", c.type === "autochtone" ? "Corps de police autochtone" : "Corps de police municipal"]);
      if (c.telephone) lignes.push(["Téléphone", `<span class="ref">${esc(c.telephone)}</span>`]);
      if (c.notes) lignes.push(["Notes", esc(c.notes)]);
      lignes.push(["Territoire", listeMunis(c.municipalites || [])]);
      try {
        const toutes = await charger("municipalites_hors_sq.geojson"); // évite les homonymes desservis par la SQ
        const noms = new Set((c.municipalites || []).map(norm));
        const fs = toutes.features.filter((x) => noms.has(norm(x.properties.nom)));
        if (fs.length) { const l = L.geoJSON({ type: "FeatureCollection", features: fs }, { style }).addTo(g); bornes = l.getBounds(); }
      } catch { /* limites pas encore générées */ }
    }
    if (bornes && bornes.isValid()) carte.fitBounds(bornes.pad(0.15), { maxZoom: 13 });
    const f = $("#fiche-lieu");
    f.innerHTML = `<button class="btn-icone fermer" aria-label="Fermer">✕</button>
      <h4>${esc(titre)}</h4>
      ${lignes.map(([a, b]) => `<div class="ligne-info"><span>${a}</span><span>${b}</span></div>`).join("")}`;
    f.hidden = false;
    $(".fermer", f).addEventListener("click", () => { f.hidden = true; g.clearLayers(); $("#choix-unite").value = ""; });
  }
  $("#choix-unite").addEventListener("change", (e) => { if (e.target.value) fermerOutilsKm(); afficherUnite(e.target.value); });

  $("#form-km").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const no = parseInt($("#km-route").value.replace(/\D/g, ""), 10);
    const km = parseFloat($("#km-km").value.replace(",", "."));
    if (!no || isNaN(km)) return toast("Entrez un numéro de route et un kilométrage");
    const rep = await charger("reperes.json");
    const liste = rep.reperes.filter((r) => r[0] === no);
    if (!liste.length) return toast(`Aucune borne trouvée pour la route ${no}`);
    let best = liste[0];
    for (const r of liste) if (Math.abs(r[1] - km) < Math.abs(best[1] - km)) best = r;
    const nr = nomRoute(no, rep);
    const titre = `${nr.court} · km ${best[1]}${best[1] !== km ? ` (borne la plus proche du km ${km})` : ""}`;
    fermerOutilsKm(); $("#km-route").blur(); $("#km-km").blur();
    etat.placer(best[4], best[3], titre, 15);
  });

  /* Recherche d'adresse ou de coordonnées (géocodage OpenStreetMap Nominatim, au Québec seulement) */
  async function chercherAdresse(q) {
    const liste = $("#adresse-res");
    liste.hidden = true; liste.innerHTML = "";
    q = q.trim();
    if (!q) return;
    const c = q.match(/^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/);
    if (c) {
      let lat = parseFloat(c[1].replace(",", ".")), lon = parseFloat(c[2].replace(",", "."));
      if (lon > 0 && lat < 0) [lat, lon] = [lon, lat];
      if (lon > 0) lon = -lon; // au Québec, la longitude est toujours négative
      return etat.placer(lat, lon, `Coordonnées ${lat.toFixed(5)}, ${lon.toFixed(5)}`, 16);
    }
    let res;
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=ca&accept-language=fr&addressdetails=1&viewbox=-79.8,62.6,-57.1,44.9&bounded=1&q=${encodeURIComponent(q)}`;
      const r = await fetch(url, { headers: { Accept: "application/json" } });
      res = r.ok ? await r.json() : [];
    } catch { return toast("Recherche d'adresse impossible pour le moment"); }
    if (!res.length) return toast(`Aucun résultat au Québec pour « ${q} »`);
    const nomCourt = (x) => {
      const a = x.address || {};
      const rue = [a.house_number, a.road].filter(Boolean).join(" ");
      const ville = a.city || a.town || a.village || a.municipality || a.hamlet || "";
      return [x.name && x.name !== a.road ? x.name : "", rue, ville].filter(Boolean).join(", ") || x.display_name.split(",").slice(0, 3).join(",");
    };
    if (res.length === 1) return etat.placer(+res[0].lat, +res[0].lon, nomCourt(res[0]), 17);
    liste.innerHTML = res.map((x, i) => `<li><button type="button" data-i="${i}"><b>${esc(nomCourt(x))}</b><small>${esc(x.display_name)}</small></button></li>`).join("");
    liste.hidden = false;
    $$("button[data-i]", liste).forEach((b) => b.addEventListener("click", () => {
      const x = res[+b.dataset.i];
      liste.hidden = true;
      etat.placer(+x.lat, +x.lon, nomCourt(x), 17);
    }));
  }
  // Outils de la carte : panneau borne km / poste, plein écran
  $("#btn-outils-km").addEventListener("click", () => {
    const f = $("#form-km"), ouvrir = f.hidden;
    f.hidden = !ouvrir;
    $("#btn-outils-km").setAttribute("aria-expanded", String(ouvrir));
    if (ouvrir) setTimeout(() => $("#km-route").focus(), 50);
  });
  const fermerOutilsKm = () => { $("#form-km").hidden = true; $("#btn-outils-km").setAttribute("aria-expanded", "false"); };
  $("#btn-plein-ecran").addEventListener("click", () => {
    const plein = document.body.classList.toggle("carte-plein");
    $("#btn-plein-ecran").setAttribute("aria-pressed", String(plein));
    $("#btn-plein-ecran").title = plein ? "Quitter le plein écran" : "Plein écran";
    setTimeout(() => etat.carte && etat.carte.invalidateSize(), 60);
    informerNatif(); // l'app iPhone cache ses barres en plein écran
  });
  $("#form-adresse").addEventListener("submit", (e) => { e.preventDefault(); $("#adresse-q").blur(); chercherAdresse($("#adresse-q").value); });
  $("#adresse-q").addEventListener("input", (e) => { if (!e.target.value) { $("#adresse-res").hidden = true; } });

  $("#btn-position").addEventListener("click", () => {
    if (!navigator.geolocation) return toast("La localisation n'est pas offerte sur cet appareil");
    toast("Recherche de votre position…");
    navigator.geolocation.getCurrentPosition(
      (p) => etat.placer(p.coords.latitude, p.coords.longitude, "Ma position", 14),
      () => toast("Position refusée ou introuvable. Autorisez la localisation pour ce site."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });

  /* ---------------- Territoires ---------------- */
  async function initCorps() {
    rendreCorps();
    try {
      const postes = await charger("sq_postes.geojson");
      const parReg = {};
      postes.features.forEach((f) => (parReg[f.properties.NOM_REG] ||= new Set()).add(f.properties.NOM_UNIT));
      $("#sq-liste").innerHTML = Object.keys(parReg).sort().map((r) => `
        <details><summary>${esc(r)} <span class="ref">(${parReg[r].size})</span></summary>
        <ul>${[...parReg[r]].sort().map((u) => `<li>${esc(u)}</li>`).join("")}</ul></details>`).join("");
    } catch (e) { $("#sq-liste").innerHTML = `<p class="vide">${esc(e.message)}</p>`; }
  }

  function rendreCorps() {
    const el = $("#corps-liste");
    if (!etat.corps.length) { el.innerHTML = `<p class="vide">Aucun corps de police enregistré pour l'instant.</p>`; return; }
    el.innerHTML = etat.corps.filter((c) => c.type !== "SQ").map((c) => `
      <div class="carte-corps">
        <span class="type ${esc(c.type)}">${esc(c.type)}</span>
        <h4><i class="pastille" style="background:${couleurCorps(c)}"></i>${esc(c.nom)} ${c.sigle ? `<span class="sigle">${esc(c.sigle)}</span>` : ""}</h4>
        ${c.telephone ? `<span class="tel">${esc(c.telephone)}</span>` : ""}
        <span class="munis">${esc((c.municipalites || []).join(", "))}</span>
        ${c.notes ? `<span class="munis">${esc(c.notes)}</span>` : ""}
      </div>`).join("");
  }

  let corpsMinuteur;
  $("#corps-q").addEventListener("input", () => { clearTimeout(corpsMinuteur); corpsMinuteur = setTimeout(chercherTerritoire, 200); });
  async function chercherTerritoire() {
    const q = norm($("#corps-q").value);
    const out = $("#corps-resultat");
    if (q.length < 2) { out.innerHTML = ""; return; }
    let munis;
    try { munis = await charger("municipalites.json"); } catch (e) { out.innerHTML = `<p class="vide">${esc(e.message)}</p>`; return; }
    const trouvees = munis.municipalites.filter((m) => !/^tno aquatique/.test(norm(m[0])) && norm(m[0]).includes(q)).sort((a, b) => (norm(a[0]) === q ? -1 : norm(b[0]) === q ? 1 : norm(a[0]).startsWith(q) ? -1 : 1)).slice(0, 8);
    if (!trouvees.length) { out.innerHTML = `<p class="vide">Aucune municipalité trouvée pour « ${esc($("#corps-q").value)} ».</p>`; return; }
    const blocs = await Promise.all(trouvees.map(async (m) => {
      const [nom, , mrc, lon, lat] = m;
      const res = await identifier(lat, lon);
      let qui, ou, c;
      const corps = corpsPourMunicipalite(nom);
      if (corps) { qui = corps.nom; c = couleurCorps(corps); ou = corps.telephone || ""; }
      else if (res.corps) { qui = res.corps.nom; c = res.corps.couleur; ou = "Corps à préciser dans Admin"; }
      else if (res.sq) { qui = "Sûreté du Québec"; c = "var(--sq)"; ou = `${res.sq.NOM_UNIT} · ${res.sq.NOM_CS}`; }
      else { qui = "Indéterminé"; c = "var(--fg-doux)"; ou = ""; }
      return `<div class="reponse" style="--c:${c}">
        <span class="ou">${esc(nom)}${mrc ? " · " + esc(mrc) : ""}</span>
        <span class="qui">${esc(qui)}</span>
        ${ou ? `<span class="ou">${esc(ou)}</span>` : ""}
        <button class="lien" data-lat="${lat}" data-lon="${lon}" data-nom="${esc(nom)}">Voir sur la carte</button>
      </div>`;
    }));
    out.innerHTML = blocs.join("");
    $$("button[data-lat]", out).forEach((b) => b.addEventListener("click", () => {
      afficherVue("carte");
      setTimeout(() => etat.placer(+b.dataset.lat, +b.dataset.lon, b.dataset.nom, 12), 120);
    }));
  }

  /* ---------------- Réglages : retenues et soldes (SQ) ---------------- */
  function brancherAllerReglages(racine) {
    $$("[data-aller-reglages]", racine).forEach((b) => b.addEventListener("click", () => {
      $("#stats-voile").hidden = true; afficherVue("compte");
      setTimeout(() => { const c = document.getElementById(b.dataset.allerReglages); if (c) c.scrollIntoView({ behavior: "smooth", block: "start" }); }, 250);
    }));
  }
  function rendreRetenuesReglages() {
    const el = $("#rg-retenues");
    if (!el || !estSQ()) return;
    const r = reglagesPaie();
    el.innerHTML = `
      
        <p class="aide">Copiez les montants par paie de votre talon. Ils restent dans votre compte, visibles par vous seulement.</p>
        <div class="paie-champs">
          <label><span>Régime de retraite RRMSQ ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" data-ret="rrmsq" value="${r.rrmsq || ""}"></label>
          <label><span>Cotisation syndicale APPQ ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" data-ret="syndicat" value="${r.syndicat || ""}"></label>
          <label><span>Assurances collectives ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" data-ret="assurances" value="${r.assurances || ""}"></label>
          <label><span>Autres retenues ($)</span><input type="number" inputmode="decimal" min="0" step="0.01" data-ret="autres" value="${r.autres || ""}"></label>
          <label class="large"><span>Période de travail payée</span><select data-ret="decalage">
            <option value="11"${+r.decalage === 11 ? " selected" : ""}>Du lundi au dimanche (ex. 5 au 18 octobre pour la paie du 29)</option>
            <option value="12"${+r.decalage === 12 ? " selected" : ""}>Se termine le samedi, 12 jours avant la paie</option>
            <option value="5"${+r.decalage === 5 ? " selected" : ""}>Se termine le samedi précédant la paie</option>
            <option value="19"${+r.decalage === 19 ? " selected" : ""}>Se termine 19 jours avant la paie</option>
          </select></label>
        </div>
        <p class="rg-sous" style="margin:6px 0">Allocations (art. 18, 19 et 21)</p>
        <div class="paie-champs">
          <label class="large"><span>Affectation</span><select data-ret="alloc">
            ${Object.entries(ALLOCATIONS_SQ).map(([k, a]) => `<option value="${k}"${(r.alloc || "") === k ? " selected" : ""}>${esc(a.nom)}</option>`).join("")}
          </select></label>
          <label class="large hr-tsp-interrupteur"><input type="checkbox" data-ret="aCharge"${r.aCharge ? " checked" : ""}><span><b>J'ai une personne à charge</b><small>Montant plus élevé pour un poste éloigné (18.10)</small></span></label>
          <label class="large"><span>Tenue de travail</span><select data-ret="habit">
            <option value=""${!r.habit ? " selected" : ""}>Uniforme</option>
            <option value="ville"${r.habit === "ville" ? " selected" : ""}>Habit de ville : 9,10 $ par jour travaillé (19.01)</option>
            <option value="civil"${r.habit === "civil" ? " selected" : ""}>Habit civil : 7,30 $ par jour travaillé (19.01)</option>
          </select></label>
          <label class="large hr-tsp-interrupteur"><input type="checkbox" data-ret="repasNuit"${r.repasNuit !== false ? " checked" : ""}><span><b>Repas de nuit (21.07)</b><small>30,50 $ par relève qui commence entre 19 h et 1 h (16 h sur 12 h), sans pièce justificative</small></span></label>
        </div>
        <button type="button" class="btn-secondaire" id="paie-ret-ok">Enregistrer mes retenues et allocations</button>
`;
    $("#paie-ret-ok", el).addEventListener("click", async () => {
      const nouv = { ...reglagesPaie() };
      $$("[data-ret]", el).forEach((i) => {
        const k = i.dataset.ret, v = parseFloat(String(i.value).replace(",", "."));
        if (i.type === "checkbox") nouv[k] = i.checked;
        else if (k === "alloc" || k === "habit") nouv[k] = i.value;
        else nouv[k] = k === "decalage" ? (+i.value || 12) : (v > 0 && v < 10000 ? Math.round(v * 100) / 100 : 0);
      });
      const { error } = await sb.from("paie_sq").upsert({ user_id: etat.profil.id, retenues: nouv, maj_le: new Date().toISOString() });
      if (error) return toast(traduireErreur(error));
      etat.paie = { ...(etat.paie || {}), retenues: nouv }; toast("Retenues enregistrées");
    });
  }
  function rendreSoldesReglages() {
    const el = $("#rg-soldes");
    if (!el || !estSQ()) return;
    const b = reglagesBanques(), base = typeHoraireSQ() === "12" ? 12 : 9;
    el.innerHTML = `
      
        <p class="aide">Pour un compte exact, inscrivez les soldes de votre talon et leur date. L'app soustrait ensuite les V et les H de votre horaire après cette date.</p>
        <div class="paie-champs">
          <label class="large"><span>Type d'horaire</span><select data-banq="horaire">
            <option value="auto"${b.horaire === "auto" ? " selected" : ""}>Détecter selon ma rotation</option>
            <option value="9"${b.horaire === "9" ? " selected" : ""}>9 heures ou hybride</option>
            <option value="12"${b.horaire === "12" ? " selected" : ""}>12 heures (annexe I)</option></select></label>
          <label><span>Vacances : solde (jours)</span><input type="number" inputmode="numeric" min="0" max="45" step="1" data-banq="vacSoldeJ" value="${b.vacSolde ? Math.floor(b.vacSolde.h / base + 1e-9) : ""}"></label>
          <label><span>+ heures</span><input type="number" inputmode="decimal" min="0" max="11.75" step="0.25" data-banq="vacSoldeH" value="${b.vacSolde ? Math.round((b.vacSolde.h - Math.floor(b.vacSolde.h / base + 1e-9) * base) * 100) / 100 : ""}"></label>
          <label class="large"><span>Solde de vacances en date du</span><input type="date" data-banq="vacSoldeD" value="${b.vacSolde ? b.vacSolde.date : ""}"></label>
          <label><span>Fériés : solde (jours)</span><input type="number" inputmode="numeric" min="0" max="25" step="1" data-banq="ferSoldeJ" value="${b.ferSolde ? Math.floor(b.ferSolde.h / base + 1e-9) : ""}"></label>
          <label><span>+ heures</span><input type="number" inputmode="decimal" min="0" max="11.75" step="0.25" data-banq="ferSoldeH" value="${b.ferSolde ? Math.round((b.ferSolde.h - Math.floor(b.ferSolde.h / base + 1e-9) * base) * 100) / 100 : ""}"></label>
          <label class="large"><span>Solde de fériés en date du</span><input type="date" data-banq="ferSoldeD" value="${b.ferSolde ? b.ferSolde.date : ""}"></label>
          <label><span>Vacances reportées (max. 36 h)</span><input type="number" inputmode="decimal" min="0" max="36" step="0.25" data-banq="vacReport" value="${b.vacReport || ""}"></label>
          <label><span>Fériés reportés (max. 12 h)</span><input type="number" inputmode="decimal" min="0" max="12" step="0.25" data-banq="ferReport" value="${b.ferReport || ""}"></label>
          <label><span>Banque TS 189 h (solde)</span><input type="number" inputmode="decimal" min="0" max="189" step="0.25" data-banq="ts189" value="${b.ts189 ? b.ts189.h : ""}"></label>
          <label><span>Banque 1 040 h (solde)</span><input type="number" inputmode="decimal" min="0" max="1040" step="0.25" data-banq="ts1040" value="${b.ts1040 ? b.ts1040.h : ""}"></label>
          <label><span>Congés D à reprendre (h)</span><input type="number" inputmode="decimal" min="0" max="60" step="0.25" data-banq="dSolde" value="${b.dSolde ? b.dSolde.h : ""}"></label>
        </div>
        <button type="button" class="btn-secondaire" id="banq-ok">Enregistrer mes soldes</button>
`;
    $("#banq-ok").addEventListener("click", async () => {
      const v = (k) => { const i = $(`[data-banq='${k}']`, el); return i ? String(i.value).trim() : ""; };
      const num = (k, max) => { const n = parseFloat(v(k).replace(",", ".")); return n >= 0 && n <= max ? Math.round(n * 100) / 100 : null; };
      const auj = aujourdhuiISO();
      const solde = (jK, hK, dK, max) => {
        if (v(jK) === "" && v(hK) === "") return null;
        const t = (num(jK, 60) || 0) * base + (num(hK, 24) || 0);
        return t <= max ? { h: Math.round(t * 100) / 100, date: v(dK) || auj } : null;
      };
      const nouv = { horaire: v("horaire") || "auto", vacReport: num("vacReport", 36) || 0, ferReport: num("ferReport", 12) || 0,
        vacSolde: solde("vacSoldeJ", "vacSoldeH", "vacSoldeD", 400), ferSolde: solde("ferSoldeJ", "ferSoldeH", "ferSoldeD", 200),
        ts189: v("ts189") === "" ? null : { h: num("ts189", 189) || 0, date: auj }, ts1040: v("ts1040") === "" ? null : { h: num("ts1040", 1040) || 0, date: auj },
        dSolde: v("dSolde") === "" ? null : { h: num("dSolde", 60) || 0, date: auj } };
      const { error } = await sb.from("paie_sq").upsert({ user_id: etat.profil.id, banques: nouv, maj_le: new Date().toISOString() });
      if (error) return toast(traduireErreur(error));
      etat.paie = { ...(etat.paie || {}), banques: nouv }; toast("Soldes enregistrés"); rendreSoldesReglages();
    });
  }
  async function initPaieReglages() {
    if (!estSQ()) return;
    await initPaie();
    rendreRetenuesReglages(); rendreSoldesReglages();
  }

  /* ---------------- Convention : calculateur de frais (art. 21, annexe K) et délai de grief (art. 31) ---------------- */
  function calculerFrais() {
    const v = (k) => { const i = $(`[data-frais='${k}']`); return i.type === "checkbox" ? i.checked : Math.max(0, parseFloat(String(i.value).replace(",", ".")) || 0); };
    const maj = 1 + v("zone") / 100;
    const repas = (v("dej") * 14.7 + v("din") * 20.2 + v("soup") * 30.5 + v("nuit") * 30.5) * maj;
    const avant = v("kmAvant"), km = v("km");
    const kmTaux1 = Math.max(0, Math.min(km, 8000 - avant)), kmTaux2 = km - kmTaux1;
    const kilometrage = kmTaux1 * 0.62 + kmTaux2 * 0.545 + v("kmExtra") * 0.155 + v("peage");
    const couchers = v("couchers"), coucher = couchers * (7.75 + (v("horsHotel") ? 22.25 : 0)) + (couchers >= 2 ? couchers * 2.45 : 0);
    const total = repas + kilometrage + coucher, $$d = dollarsTS;
    $("#frais-res").innerHTML = `<dt>Repas${maj > 1 ? ` (+${Math.round((maj - 1) * 100)} %)` : ""}</dt><dd>${$$d(repas)}</dd>
      <dt>Kilométrage${kmTaux2 ? ` (${Math.round(kmTaux1)} km à 0,62 $, ${Math.round(kmTaux2)} km à 0,545 $)` : ""}</dt><dd>${$$d(kilometrage)}</dd>
      <dt>Coucher${couchers >= 2 ? " et appels (21.12)" : ""}</dt><dd>${$$d(coucher)}</dd>
      <dt class="total">Total à réclamer</dt><dd class="total">${$$d(total)}</dd>`;
  }
  $$("[data-frais]").forEach((i) => i.addEventListener("input", calculerFrais));
  calculerFrais();
  function calculerGrief() {
    const d = $("#grief-date").value, out = $("#grief-res");
    if (!d) { out.innerHTML = `<span>Indiquez la date de l'événement.</span>`; return; }
    const t = $("#grief-type").value;
    let limite;
    if (t === "harcelement") { const x = new Date(d + "T12:00"); x.setMonth(x.getMonth() + 24); limite = x.toISOString().slice(0, 10); }
    else limite = isoPlus(d, t === "accelere" ? 10 : 90);
    const reste = jourUTC(limite) - jourUTC(aujourdhuiISO());
    out.innerHTML = `<b>${esc(dateCourte(limite, true))}</b><span>${reste > 0 ? `Il reste ${reste} jour${reste > 1 ? "s" : ""}` : reste === 0 ? "C'est aujourd'hui la dernière journée" : `Délai dépassé depuis ${-reste} jour${-reste > 1 ? "s" : ""}`}</span>`;
    out.classList.toggle("depasse", reste < 0);
  }
  ["#grief-date", "#grief-type"].forEach((q) => $(q).addEventListener("input", calculerGrief));
  calculerGrief();

  /* ---------------- Mon compte : rémunération SQ ---------------- */
  const pctFr = (n) => String(n).replace(".", ",") + " %";
  function lirePaieForm() {
    const manuel = parseFloat(String($("#paie-manuel").value).replace(/\s/g, "").replace(",", "."));
    const re = $("#paie-rempl-emploi").value || null;
    return { date_entree: $("#paie-entree").value || null, emploi: $("#paie-emploi").value || null, salaire_manuel: manuel >= 20000 && manuel <= 400000 ? manuel : null,
      rempl_emploi: re, rempl_debut: re ? $("#paie-rempl-debut").value || null : null, rempl_fin: re ? $("#paie-rempl-fin").value || null : null };
  }
  function rendrePaie() {
    const out = $("#paie-resultat"), f = lirePaieForm();
    if (f.date_entree && f.date_entree > aujourdhuiISO()) { out.innerHTML = `<p class="message erreur">La date d'entrée ne peut pas être dans le futur.</p>`; return; }
    const s = salaireSQ(f);
    if (!s) { out.innerHTML = `<p class="aide">Indiquez votre date d'entrée et votre emploi pour voir votre traitement.</p>`; return; }
    const ans = Math.floor(s.ans), mois = Math.floor((s.ans - ans) * 12 + 1e-9);
    out.innerHTML = `<div class="paie-carte">
        <div class="paie-total"><small>Traitement annuel ${s.manuel ? "inscrit" : "estimé"}</small><b>${dollarsTS(s.annuel)}</b><span>${esc(s.emploi)} · échelon ${esc(s.echelon)}</span></div>
        <dl class="vt-detail">
          <dt>Ancienneté</dt><dd>${ans} an${ans > 1 ? "s" : ""}${mois ? ` ${mois} mois` : ""}</dd>
          <dt>Échelle (taux au ${esc(s.dateTaux.split("-").reverse().join("-"))})</dt><dd>${dollarsTS(s.base)}</dd>
          <dt>Ancienneté (art. 11.09)</dt><dd>${s.anc ? "+ " + pctFr(s.anc) : "—"}</dd>
          <dt>Niveau de service 6 (art. 11.17)</dt><dd>+ ${pctFr(s.niv6)}</dd>
          ${s.manuel ? `<dt>Estimation selon l'échelle</dt><dd>${dollarsTS(s.calcule)}</dd>` : ""}
          <dt>Taux horaire régulier (÷ 2 080)</dt><dd>${dollarsTS(s.tauxRegulier)}</dd>
          <dt class="total">Taux pour le temps supp. (÷ 2 000)</dt><dd class="total">${dollarsTS(s.tauxTS)}</dd>
          <dt>Temps et demi · temps double</dt><dd>${dollarsTS(s.tauxTS * 1.5)} · ${dollarsTS(s.tauxTS * 2)}</dd>
        </dl>
        ${s.prochainEchelon ? `<p class="aide">Prochain échelon : ${esc(s.prochainEchelon)} de service.</p>` : ""}
        ${(() => {
          if (!f.rempl_emploi || !f.rempl_debut) return "";
          const iso = f.rempl_debut > aujourdhuiISO() ? f.rempl_debut : aujourdhuiISO();
          const r = tauxMinimumEmploi(f.rempl_emploi, iso) * (1 + (s.anc || 0) / 100);
          const plus = Math.max(0, r - s.annuel);
          const sup = f.rempl_emploi === "sergent_superviseur_releve";
          return `<div class="paie-desig"><b>Désignation : ${esc(EMPLOIS_SQ[f.rempl_emploi].nom)}</b>
            <span>Du ${esc(f.rempl_debut)}${f.rempl_fin ? ` au ${esc(f.rempl_fin)}` : " · sans date de fin"}</span>
            <dl class="vt-detail"><dt>Traitement de l'emploi remplacé (minimum + ancienneté, 17.04 a)</dt><dd>${dollarsTS(r)}</dd>
            <dt>En plus, par heure travaillée à temps régulier</dt><dd>${plus ? dollarsTS(plus / 2080) : "— (votre traitement est déjà égal ou plus élevé)"}</dd></dl>
            <p class="aide">Ajouté à chaque jour travaillé de la période dans Horaire et Ma paie (17.04 c). ${sup ? "Moins de 4 jours travaillés : taux de chef d'équipe de patrouille (17.04 b). " : ""}Plus de 30 jours : le temps supplémentaire fait dans l'emploi remplacé est calculé sur son traitement (17.04 d); celui fait comme agent reste à votre taux (choix « Fait comme » dans Horaire). Un remplacement inscrit sur une journée dans Horaire a priorité.</p></div>`;
        })()}
        <p class="aide">Estimation selon l'échelle et l'ancienneté comptée depuis la date d'entrée. Les ajustements de fonction (annexe B), les primes (soir, nuit, fin de semaine, rotation) et les absences ne sont pas inclus. Votre talon de paie fait foi.</p>
      </div>`;
  }
  async function initPaie() {
    if (!estSQ()) return;
    const p = await chargerPaie(true).catch(() => null);
    $("#paie-entree").max = aujourdhuiISO();
    $("#paie-entree").value = (p && p.date_entree) || "";
    $("#paie-emploi").value = (p && p.emploi) || "";
    $("#paie-manuel").value = (p && p.salaire_manuel) ? Math.round(p.salaire_manuel) : "";
    $("#paie-ajuster").open = !!(p && p.salaire_manuel);
    $("#paie-rempl-emploi").value = (p && p.rempl_emploi) || "";
    $("#paie-rempl-debut").value = (p && p.rempl_debut) || "";
    $("#paie-rempl-fin").value = (p && p.rempl_fin) || "";
    $("#paie-rempl").open = !!(p && p.rempl_emploi);
    rendrePaie();
  }
  ["#paie-entree", "#paie-emploi", "#paie-manuel", "#paie-rempl-emploi", "#paie-rempl-debut", "#paie-rempl-fin"].forEach((q) => $(q).addEventListener("input", rendrePaie));
  $("#form-paie").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = lirePaieForm();
    if (!f.date_entree || !f.emploi) return toast("Indiquez votre date d'entrée et votre emploi");
    if (f.date_entree > aujourdhuiISO()) return toast("La date d'entrée ne peut pas être dans le futur");
    if (f.rempl_emploi && !f.rempl_debut) return toast("Indiquez la date de début de la désignation");
    if (f.rempl_fin && f.rempl_debut && f.rempl_fin < f.rempl_debut) return toast("La date de fin doit suivre la date de début");
    const { error } = await sb.from("paie_sq").upsert({ user_id: etat.profil.id, ...f, maj_le: new Date().toISOString() });
    if (error) return toast(traduireErreur(error));
    etat.paie = { ...(etat.paie || {}), ...f }; toast("Rémunération enregistrée");
  });
  $("#paie-effacer").addEventListener("click", async () => {
    const { error } = await sb.from("paie_sq").delete().eq("user_id", etat.profil.id);
    if (error) return toast(traduireErreur(error));
    etat.paie = null; $("#paie-entree").value = ""; $("#paie-emploi").value = ""; $("#paie-manuel").value = ""; rendrePaie();
    toast("Données de rémunération effacées");
  });
  // Convention : échelle salariale (annexe T)
  function rendreEchelle() {
    const el = $("#cv-echelle-contenu");
    if (!el || el.dataset.fait) return;
    const dates = DATES_ECHELLE_SQ.map((d) => d.split("-").reverse().join("-"));
    const k = DATES_ECHELLE_SQ.reduce((acc, d, i) => (aujourdhuiISO() >= d ? i : acc), 0);
    const lignes = Object.entries(EMPLOIS_SQ).map(([, e]) => e.echelons.map((ech, i) => `<tr${i === 0 ? ' class="debut-emploi"' : ""}><th>${i === 0 ? `<b>${esc(e.nom)}</b>` : ""}${e.echelons.length > 1 ? `<small>${esc(ech.libelle)}</small>` : ""}</th>${ech.taux.map((t, j) => `<td${j === k ? ' class="actuel"' : ""}>${t.toLocaleString("fr-CA")}</td>`).join("")}</tr>`).join("")).join("");
    el.innerHTML = `<div class="table-defile"><table class="table-vitesse cv-table-echelle"><thead><tr><th>Emploi · échelon</th>${dates.map((d, j) => `<th${j === k ? ' class="actuel"' : ""}>${d}</th>`).join("")}</tr></thead><tbody>${lignes}</tbody></table></div>
      <ul class="cv-echelle-notes">
        <li><b>Ancienneté (11.09)</b> : + 6 % à 6 ans, 7 % à 10 ans, 9 % à 14 ans, 11 % à 21 ans.</li>
        <li><b>Niveau de service 6 (11.17)</b> : + 5 % depuis le 1ᵉʳ avril 2025, + 6 % depuis le 1ᵉʳ avril 2026.</li>
        <li><b>Taux horaire</b> : traitement ÷ 2 080 (2.22). Temps supplémentaire : traitement ÷ 2 000, à temps et demi, ou temps double dans les cas de l'art. 12.02.</li>
        <li>Taux en vigueur à la révision de la classification (1ᵉʳ janvier 2025), puis aux 1ᵉʳˢ avril. La colonne en couleur est celle d'aujourd'hui.</li>
      </ul>
      <button type="button" class="btn-secondaire" id="cv-mon-salaire">Calculer mon salaire</button>`;
    el.dataset.fait = "1";
    $("#cv-mon-salaire").addEventListener("click", () => { afficherVue("compte"); setTimeout(() => $("#rg-paie-bloc").scrollIntoView({ behavior: "smooth", block: "start" }), 250); });
  }

  /* ---------------- Site public : outils à essayer sans compte (données publiques, aucun appel au serveur) ---------------- */
  (function essaiPublic() {
    const racine = document.getElementById("essai");
    if (!racine) return;
    $$("[data-essai]", racine).forEach((b) => b.addEventListener("click", () => {
      $$("[data-essai]", racine).forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      $$("[data-panneau]", racine).forEach((p) => (p.hidden = p.dataset.panneau !== b.dataset.essai));
    }));
    const choisir = (zone, b) => $$("button", zone).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    // Vitesse : 100 km/h seulement, trois exemples
    function rendreV(v) {
      const r = calculVitesse(100, v, "normale");
      $("#es-vitesse-res").innerHTML = `
        <div class="essai-chiffres">
          <div><small>Excès</small><b>${r.exces} km/h</b></div>
          <div><small>Amende</small><b>${dollars(r.amende)}</b></div>
          <div><small>Total à payer</small><b>${dollars(r.total)}</b></div>
          <div><small>Points</small><b>${r.points}</b></div>
        </div>
        ${r.gev ? `<p class="essai-gev">Grand excès de vitesse : amende et points doublés, suspension immédiate du permis.</p>` : ""}`;
    }
    $$("#es-vitesses button").forEach((b) => b.addEventListener("click", () => { choisir($("#es-vitesses"), b); rendreV(+b.dataset.v); }));
    rendreV(120);
    // Article : trois exemples, extrait seulement
    $$("#es-articles button").forEach((b) => b.addEventListener("click", async () => {
      choisir($("#es-articles"), b);
      const out = $("#es-article-res");
      let arts;
      try { arts = await charger("csr.json"); } catch { out.innerHTML = `<p class="essai-aide">Impossible de charger l'exemple.</p>`; return; }
      const x = arts.find((a) => a.numero === b.dataset.a);
      if (!x) { out.innerHTML = ""; return; }
      const t = x.texte.replace(/\n/g, " ");
      out.innerHTML = `<article class="essai-article"><b>Art. ${esc(x.numero)} CSR</b><p>${esc(t.length > 180 ? t.slice(0, 180).replace(/\s\S*$/, "") + "…" : t)}</p></article>`;
    }));
    // Qui couvre : trois exemples
    $$("#es-munis button").forEach((b) => b.addEventListener("click", async () => {
      choisir($("#es-munis"), b);
      const out = $("#es-muni-res");
      let idx;
      try { idx = await charger("municipalites.json"); if (!etat.corps) await chargerCorps(); } catch { out.innerHTML = `<p class="essai-aide">Exemple indisponible.</p>`; return; }
      const m = idx.municipalites.find((x) => norm(x[0]) === norm(b.dataset.m));
      if (!m) { out.innerHTML = ""; return; }
      const [nom, , mrc, , , sq] = m;
      const c = etat.corps && corpsPourMunicipalite(nom);
      const qui = c && !/s[ûu]ret[ée] du qu[ée]bec/i.test(c.nom) ? c.nom : sq ? "Sûreté du Québec" : "Corps de police municipal ou régional";
      out.innerHTML = `<div class="essai-muni"><small>${esc(nom)}${mrc ? " · MRC " + esc(mrc) : ""}</small><b>${esc(qui)}</b></div>`;
    }));
  })();
  // Vidéo de présentation : joue sans son quand elle est visible (sauf si l'appareil demande moins d'animations)
  (() => {
    const v = $("#site-annonce"), b = $("#site-annonce-jouer");
    if (!v) return;
    const reduit = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const jouer = () => { v.preload = "auto"; v.play().then(() => (b.hidden = true)).catch(() => (b.hidden = false)); };
    b.addEventListener("click", () => { v.controls = true; jouer(); });
    v.addEventListener("pause", () => { if (!v.controls) b.hidden = false; });
    if (reduit || !("IntersectionObserver" in window)) return;
    new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) jouer(); else v.pause(); }), { threshold: .45 }).observe(v);
  })();
  $("#site-partager") && $("#site-partager").addEventListener("click", async () => {
    const donnees = { title: "Police Management", text: "L'outil de poche des policiers du Québec : horaire, lois, vitesses, carte et Québec 511. Gratuit.", url: "https://policemanagement.ca" };
    try { if (navigator.share) { await navigator.share(donnees); return; } } catch { return; }
    copier(donnees.url); toast("Lien copié");
  });

  /* ---------------- État du service : panne, mise à jour ou panne annoncée (publié par l'administrateur) ----------------
     Pendant une panne ou une mise à jour, seul l'administrateur a accès à l'app. Une panne annoncée affiche un avis,
     puis bloque l'app automatiquement de l'heure de début à l'heure de fin. */
  const etatSvc = { donnees: null, injoignable: false, minuteur: null, passeConnexion: false };
  const TEXTES_ETAT = {
    panne: { titre: "Panne en cours", defaut: "Le service est interrompu. Nous travaillons à régler le problème." },
    maintenance: { titre: "Mise à jour des serveurs en cours", defaut: "Le service est interrompu le temps de la mise à jour." },
    planifiee: { titre: "Interruption prévue en cours", defaut: "Le service est interrompu pour une intervention planifiée." },
    annonce: { titre: "Panne de service prévue", defaut: "Le service sera interrompu pendant cette période. Planifiez en conséquence." },
    injoignable: { titre: "Serveurs injoignables", defaut: "Impossible de joindre les serveurs pour le moment. Réessayez dans quelques minutes." },
  };
  const dateEtat = (iso, long) => new Date(iso).toLocaleString("fr-CA", { weekday: long ? "long" : "short", day: "numeric", month: long ? "long" : "short", hour: "2-digit", minute: "2-digit" });
  function dansDelai(iso) {
    const min = Math.round((new Date(iso) - Date.now()) / 60000);
    if (min <= 0) return "d'un instant à l'autre";
    if (min < 60) return `dans ${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return h < 48 ? `dans ${h} h${m ? " " + String(m).padStart(2, "0") : ""}` : `dans ${Math.round(h / 24)} jours`;
  }
  function etatEffectif() {
    if (etatSvc.injoignable) return { type: "injoignable", bloque: false };
    const d = etatSvc.donnees;
    if (!d || d.mode === "normal") return { type: "normal", bloque: false };
    if (d.mode === "annonce") {
      const maint = Date.now();
      if (d.debut_prevu && maint < new Date(d.debut_prevu)) return { type: "annonce", bloque: false };
      if (d.fin_prevue && maint < new Date(d.fin_prevue)) return { type: "planifiee", bloque: true };
      return { type: "normal", bloque: false };
    }
    return { type: d.mode, bloque: true };
  }
  async function chargerEtatService() {
    try {
      const { data, error } = await sb.from("etat_service").select("mode, message, debut_prevu, fin_prevue, depuis").eq("id", 1).maybeSingle();
      if (error) throw error;
      etatSvc.donnees = data; etatSvc.injoignable = false;
    } catch (e) {
      etatSvc.injoignable = navigator.onLine !== false; // hors ligne : ce n'est pas une panne du service
    }
    rendreEtatService();
  }
  function rendreEtatService() {
    const e = etatEffectif(), d = etatSvc.donnees || {}, t = TEXTES_ETAT[e.type];
    const admin = !!(etat.profil && etat.profil.role === "admin");
    const cle = `${e.type}|${d.depuis || ""}`;
    let masque = false; try { masque = sessionStorage.getItem("pm-etat-masque") === cle; } catch { /* facultatif */ }
    // Bandeau : avis de panne prévue, état en cours (vu par l'admin), serveurs injoignables
    const bandeau = $("#etat-bandeau");
    const montrerBandeau = !!t && !masque && (!e.bloque || admin);
    bandeau.hidden = !montrerBandeau;
    bandeau.className = "etat-bandeau etat-m-" + (e.type === "planifiee" ? "maintenance" : e.type);
    if (t) {
      $("#etat-titre").textContent = t.titre + (e.bloque && admin ? " · accès réservé à l'admin" : "");
      let detail = d.message || t.defaut;
      if (e.type === "annonce") detail = `Du ${dateEtat(d.debut_prevu)} au ${dateEtat(d.fin_prevue)} (${dansDelai(d.debut_prevu)}). ` + (d.message || t.defaut);
      else if (e.bloque && d.fin_prevue) detail += ` Fin prévue : ${dateEtat(d.fin_prevue)}.`;
      $("#etat-detail").textContent = detail;
    }
    // Écran bloquant : tout le monde sauf l'administrateur
    const nonConnecte = !etat.profil;
    const bloquer = e.bloque && !admin && !(nonConnecte && etatSvc.passeConnexion);
    $("#etat-voile").hidden = !bloquer;
    if (bloquer) {
      $("#etat-voile-titre").textContent = t.titre;
      $("#etat-voile-msg").textContent = d.message || t.defaut;
      $("#etat-voile-fin").innerHTML = d.fin_prevue
        ? `La panne devrait être terminée le <b>${esc(dateEtat(d.fin_prevue, true))}</b> (${esc(dansDelai(d.fin_prevue))}).`
        : "Revenez dans quelques minutes.";
      $("#etat-admin-passer").hidden = !nonConnecte;
    }
    document.documentElement.classList.toggle("etat-actif", montrerBandeau);
    majAdminEtat();
  }
  $("#etat-fermer").addEventListener("click", () => {
    const e = etatEffectif();
    try { sessionStorage.setItem("pm-etat-masque", `${e.type}|${(etatSvc.donnees || {}).depuis || ""}`); } catch { /* facultatif */ }
    rendreEtatService();
  });
  $("#etat-reessayer").addEventListener("click", () => { $("#etat-reessayer").disabled = true; chargerEtatService().finally(() => ($("#etat-reessayer").disabled = false)); });
  // Avant connexion : l'administrateur peut ouvrir l'écran de connexion; tout autre compte est bloqué une fois connecté
  $("#etat-admin-passer").addEventListener("click", () => { etatSvc.passeConnexion = true; rendreEtatService(); if ($("#ecran-auth").hidden) ouvrirAuth("connexion"); });
  function surveillerEtatService() {
    chargerEtatService();
    clearInterval(etatSvc.minuteur);
    etatSvc.minuteur = setInterval(() => { if (document.visibilityState === "visible") chargerEtatService(); else rendreEtatService(); }, 60000);
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") chargerEtatService(); });
  window.addEventListener("online", chargerEtatService);
  surveillerEtatService();

  // Administration : publier l'état
  let modeAdminEtat = "normal";
  const valeurDateHeure = (iso) => { if (!iso) return ["", ""]; const f = new Date(iso); f.setMinutes(f.getMinutes() - f.getTimezoneOffset()); const x = f.toISOString(); return [x.slice(0, 10), x.slice(11, 16)]; };
  const lireDateHeure = (dq, hq) => { const dd = $(dq).value, hh = $(hq).value; return dd ? new Date(`${dd}T${hh || "00:00"}`).toISOString() : null; };
  function majAdminEtat() {
    const el = $("#adm-etat-actuel");
    if (!el) return;
    const d = etatSvc.donnees, e = etatEffectif();
    if (!d) { el.textContent = ""; return; }
    el.textContent = e.type === "normal" ? "En ce moment : service normal." :
      e.type === "annonce" ? `En ce moment : panne annoncée du ${dateEtat(d.debut_prevu)} au ${dateEtat(d.fin_prevue)}. L'app sera bloquée automatiquement pendant cette période.` :
      `En ce moment : ${TEXTES_ETAT[e.type].titre.toLowerCase()} depuis ${dateEtat(d.mode === "annonce" ? d.debut_prevu : d.depuis)}. Les membres n'ont pas accès à l'app.`;
  }
  function choisirModeAdmin(m) {
    modeAdminEtat = m;
    $$("[data-etat-mode]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.etatMode === m)));
    $("#adm-etat-champs").hidden = m === "normal";
    $("#adm-etat-debut-bloc").hidden = m !== "annonce";
    $("#adm-etat-fin-titre").textContent = m === "annonce" ? "Fin de la panne prévue" : "La panne sera terminée le (facultatif)";
    $("#adm-etat-aide").textContent = m === "annonce"
      ? "Un avis s'affiche dès maintenant. À l'heure du début, l'app se bloque automatiquement pour tout le monde sauf vous, puis se rouvre à l'heure de fin."
      : m === "normal" ? "Le service revient à la normale pour tout le monde." : "Dès la publication, seuls vous (administrateur) avez accès à l'app. Les membres voient l'écran de panne et l'heure de fin prévue.";
  }
  $$("[data-etat-mode]").forEach((b) => b.addEventListener("click", () => choisirModeAdmin(b.dataset.etatMode)));
  function initAdminEtat() {
    const d = etatSvc.donnees || {};
    choisirModeAdmin(d.mode || "normal");
    $("#adm-etat-msg").value = d.message || "";
    const [fd, fh] = valeurDateHeure(d.fin_prevue); $("#adm-etat-fin-date").value = fd; $("#adm-etat-fin-heure").value = fh;
    const [dd, dh] = valeurDateHeure(d.debut_prevu); $("#adm-etat-debut-date").value = dd; $("#adm-etat-debut-heure").value = dh;
    majAdminEtat();
  }
  $("#adm-etat-ok").addEventListener("click", async () => {
    const m = modeAdminEtat;
    const debut = m === "annonce" ? lireDateHeure("#adm-etat-debut-date", "#adm-etat-debut-heure") : null;
    const fin = m === "normal" ? null : lireDateHeure("#adm-etat-fin-date", "#adm-etat-fin-heure");
    if (m === "annonce" && (!debut || !fin)) return toast("Indiquez la date et l'heure du début et de la fin");
    if (fin && new Date(fin) <= new Date(debut || Date.now())) return toast("La fin doit être après " + (debut ? "le début" : "maintenant"));
    const b = $("#adm-etat-ok"); b.disabled = true;
    const { data, error } = await sb.rpc("admin_etat_service_v2", { p_mode: m, p_message: $("#adm-etat-msg").value, p_debut: debut, p_fin: fin });
    b.disabled = false;
    if (error) return toast(traduireErreur(error));
    etatSvc.donnees = data; etatSvc.injoignable = false;
    try { sessionStorage.removeItem("pm-etat-masque"); } catch { /* facultatif */ }
    rendreEtatService();
    toast(m === "normal" ? "Service revenu à la normale" : m === "annonce" ? "Panne annoncée à tous les membres" : "Panne publiée : les membres n'ont plus accès");
  });

  /* ---------------- Visite guidée : explications pour les nouveaux membres et les nouvelles sections ----------------
     nouveau: true = montrée aussi aux membres existants (nouvelle fonction); sinon seulement aux nouveaux comptes. */
  const DEBUT_VISITES = "2026-10-23";
  const VISITES = {
    bienvenue: { titre: "Bienvenue dans Police Management", vue: "accueil", etapes: [
      { titre: "Bienvenue !", texte: "Voici une visite rapide de l'app. Vous pourrez la revoir en tout temps dans Réglages › Visite guidée." },
      { sel: '.nav [data-vue="fonctions"]', titre: "Fonctionnalités et recherche", texte: "Tous les outils sont ici, avec la recherche : un article de loi, une municipalité ou une section de l'app en quelques lettres." },
      { sel: "#ac-echeances", titre: "À ne pas oublier", texte: "Les dates limites du contrat de travail et les congés à planifier avant de les perdre." },
      { sel: "#ac-p-infos", titre: "L'essentiel du jour", texte: "L'Accueil montre vos annonces, vos échéances et ce qui vous attend aujourd'hui. Tous les outils sont dans l'onglet « Fonctionnalités »." },
      { sel: ".nav [data-vue='horaire']", titre: "Horaire", texte: "Votre calendrier de travail : quarts, exceptions et événements." },
      { sel: ".nav [data-vue='paie']", titre: "Paie", texte: "Votre paie, vos banques, le temps supplémentaire, le compte de dépenses, la retraite et le contrat de travail." },
      { sel: ".nav [data-vue='csr']", titre: "Terrain", texte: "Les lois, les vitesses, la carte (« Où suis-je ? », bornes, qui couvre le territoire) et la météo avec Québec 511." },
      { sel: ".nav [data-vue='fonctions']", titre: "Fonctionnalités", texte: "Tous les outils au même endroit : lois, vitesses, carte, paie, forum, idées… avec la recherche." },
      { sel: "#btn-menu", titre: "Votre compte", texte: "Mon compte, Bien-être et soutien, installer l'app et se déconnecter." },
      { sel: '.nav [data-vue="fonctions"]', titre: "Réglages", texte: "Apparence (dont le mode nuit rouge), notifications et cette visite guidée : dans Fonctionnalités › Mon compte et réglages." },
    ] },
    horaire: { titre: "L'horaire", vue: "horaire", nouveau: true, etapes: [
      { sel: "#hr-onglets-vue", titre: "Calendrier et Heures", texte: "Votre calendrier d'un côté, vos heures du mois et de l'année de l'autre. La paie a maintenant son propre onglet, et l'horaire du poste est dans l'onglet Poste." },
      { sel: "#cal-ajout", titre: "Le bouton +", texte: "Modifier le quart d'une journée, planifier le congé des Fêtes ou ajouter un événement personnel." },
      { sel: "#hr-grille, #cal-zone", titre: "Toucher une journée", texte: "Touchez une journée pour voir son détail, puis « Modifier » pour noter vacances, maladie, temps supplémentaire, etc." },
      { sel: "#hr-config", titre: "Votre rotation", texte: "Configurez votre rotation une seule fois (H1 hybride et autres modèles). L'app calcule ensuite tous vos quarts." },
      { sel: "#hr-abo-btn", titre: "Calendrier abonné", texte: "Votre horaire dans le Calendrier de l'iPhone, Google Agenda ou Outlook, mis à jour tout seul." },
    ] },
    jour: { titre: "La fiche d'une journée", nouveau: true, etapes: [
      { sel: "#hr-jour-choix", titre: "Le code de la journée", texte: "J, S, N, vacances, maladie, férié, banque de temps, événement familial… Chaque code suit les règles du contrat." },
      { sel: "#ts-simple", titre: "Temps supplémentaire", texte: "Nouveau : entrez seulement l'heure de début et de fin. L'app trouve si c'est avant ou après votre quart. Les cas particuliers sont dans « Plus d'options »." },
      { sel: "#hr-jour-ok", titre: "Enregistrer", texte: "Enregistre la journée et son temps supplémentaire. « Revenir à la rotation » efface les changements de la journée." },
    ] },
    remuneration: { titre: "Rémunération (SQ)", nouveau: true, sq: true, etapes: [
      { sel: ".hr-stats-vue .stats-mode", titre: "Paie, réclamations et retraite", texte: "Paie aux deux semaines, banques, réclamation de temps supplémentaire, compte de dépenses, retraite et contrat de travail. Glissez pour voir toutes les sections." },
      { sel: "#stats-contenu", titre: "Calcul selon le contrat", texte: "Primes, temps supplémentaire, impôts et cotisations 2026. Entrez vos retenues et vos soldes dans Mon compte pour un résultat exact." },
    ] },
    csr: { titre: "Les lois", vue: "csr", etapes: [
      { sel: "#loi-choix", titre: "Choisir la loi", texte: "CSR, Code criminel, cannabis, drogues, véhicules hors route et plus." },
      { sel: "#csr-q", titre: "Chercher", texte: "Un numéro d'article (ex. 328) ou des mots-clés (ex. cellulaire)." },
      { sel: "[data-csr-onglet='vitesse']", titre: "Vitesses et frais", texte: "Calculez l'amende, les frais, la contribution et les points d'un excès de vitesse." },
      { sel: "[data-csr-onglet='favoris']", titre: "Favoris", texte: "Touchez l'étoile d'un article pour le retrouver ici." },
    ] },
    carte: { titre: "La carte", vue: "carte", etapes: [
      { sel: "#adresse-q", titre: "Chercher un lieu", texte: "Une adresse, un lieu ou des coordonnées : l'app indique le corps de police, le poste et la borne la plus proche." },
      { sel: "#btn-position", titre: "Ma position", texte: "Votre position reste sur votre appareil : la carte ne la transmet jamais." },
    ] },
    feuille: { titre: "La feuille de poste", vue: "feuille", etapes: [
      { titre: "Feuille de poste", texte: "La feuille de votre poste, visible seulement par les membres du même poste. N'y mettez aucun renseignement opérationnel ou personnel." },
    ] },
    convention: { titre: "La convention (SQ)", vue: "convention", sq: true, etapes: [
      { sel: "#cv-echelle", titre: "Échelle salariale", texte: "Les taux de l'annexe T, avec la colonne d'aujourd'hui en couleur." },
      { sel: "#cv-frais", titre: "Frais de déplacement", texte: "Repas, kilométrage et coucher selon l'annexe K." },
      { sel: "#cv-grief", titre: "Délai de grief", texte: "La date limite pour déposer un grief selon l'article 31." },
      { sel: "#cv-texte", titre: "Poser une question", texte: "Écrivez ou dictez votre question comme à un collègue : l'IA Police Management cite mot pour mot les passages du contrat qui répondent." },
    ] },
  };
  const visite = { cle: null, etapes: [], i: 0 };
  const lireVisites = () => { try { return JSON.parse(localStorage.getItem("pm-visites") || "{}"); } catch { return {}; } };
  const visitesAuto = () => { try { return localStorage.getItem("pm-visites-auto") !== "0"; } catch { return true; } };
  function marquerVisite(cle) { const v = lireVisites(); v[cle] = aujourdhuiISO(); try { localStorage.setItem("pm-visites", JSON.stringify(v)); } catch { /* facultatif */ } }
  function cibleVisible(sel) {
    if (!sel) return null;
    for (const el of document.querySelectorAll(sel)) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && !el.closest("[hidden]")) return el; }
    return null;
  }
  function lancerVisite(cle, force) {
    const v = VISITES[cle];
    if (!v || (v.sq && !estSQ())) return false;
    if (v.vue && etat.vue !== v.vue) { afficherVue(v.vue); setTimeout(() => lancerVisite(cle, force), 700); return true; }
    visite.cle = cle; visite.etapes = v.etapes; visite.i = 0;
    $("#visite").hidden = false; document.documentElement.classList.add("visite-active");
    montrerEtape();
    return true;
  }
  function montrerEtape() {
    const e = visite.etapes[visite.i], el = cibleVisible(e.sel);
    $("#visite-etape").textContent = `${visite.i + 1} / ${visite.etapes.length}`;
    $("#visite-titre").textContent = e.titre; $("#visite-texte").textContent = e.texte;
    $("#visite-prec").hidden = visite.i === 0;
    $("#visite-suiv").textContent = visite.i === visite.etapes.length - 1 ? "Terminé" : "Suivant";
    const trou = $("#visite-trou"), bulle = $("#visite-bulle");
    if (!el) { trou.style.cssText = "left:50%;top:50%;width:0;height:0"; bulle.className = "visite-bulle centre"; bulle.style.cssText = ""; return; }
    el.scrollIntoView({ block: "center", behavior: "instant" in el ? "instant" : "auto" });
    setTimeout(() => {
      const r = el.getBoundingClientRect(), m = 6, W = window.innerWidth, Hh = window.innerHeight;
      trou.style.cssText = `left:${r.left - m}px;top:${r.top - m}px;width:${r.width + 2 * m}px;height:${r.height + 2 * m}px`;
      bulle.className = "visite-bulle";
      const largeur = Math.min(340, W - 24), gauche = Math.max(12, Math.min(W - largeur - 12, r.left + r.width / 2 - largeur / 2));
      const enBas = r.bottom + 14 + 190 < Hh || r.top < Hh / 2;
      bulle.style.cssText = `left:${gauche}px;width:${largeur}px;${enBas ? `top:${Math.min(Hh - 200, r.bottom + 14)}px` : `bottom:${Math.max(12, Hh - r.top + 14)}px`}`;
    }, 260);
  }
  function fermerVisite(terminee) {
    if (visite.cle) marquerVisite(visite.cle);
    $("#visite").hidden = true; document.documentElement.classList.remove("visite-active");
    if (terminee && visite.cle === "bienvenue") toast("Bonne utilisation ! Revoyez la visite dans Réglages › Visite guidée.");
    visite.cle = null;
  }
  $("#visite-suiv").addEventListener("click", () => { if (visite.i < visite.etapes.length - 1) { visite.i++; montrerEtape(); } else fermerVisite(true); });
  $("#visite-prec").addEventListener("click", () => { if (visite.i > 0) { visite.i--; montrerEtape(); } });
  $("#visite-passer").addEventListener("click", () => fermerVisite(false));
  document.addEventListener("keydown", (e) => { if ($("#visite").hidden) return; if (e.key === "Escape") fermerVisite(false); else if (e.key === "ArrowRight") $("#visite-suiv").click(); else if (e.key === "ArrowLeft" && visite.i > 0) $("#visite-prec").click(); });
  window.addEventListener("resize", () => { if (!$("#visite").hidden) montrerEtape(); });
  // Déclenchement automatique : nouveaux comptes (toutes les visites) ou nouvelles fonctions (visites « nouveau »)
  function visiteAutomatique(cle) {
    if (guideAVoir()) { guideVideoAutomatique(); return; } // la vidéo de présentation passe en premier
    if (!visitesAuto() || !etat.profil || !$("#visite").hidden || !$("#guide-video").hidden) return;
    if (["#consent-voile", "#avert-voile", "#nouv-voile", "#etat-voile", "#intro"].some((q) => { const x = $(q); return x && !x.hidden; })) return;
    const v = VISITES[cle];
    if (!v || lireVisites()[cle] || (v.sq && !estSQ())) return;
    const nouveauCompte = (etat.profil.cree_le || "") >= DEBUT_VISITES;
    if (!nouveauCompte && !v.nouveau) return;
    if (cle !== "bienvenue" && nouveauCompte && !lireVisites().bienvenue) return; // d'abord la visite de bienvenue
    lancerVisite(cle);
  }
  function visiteDeVue(nom) {
    const cle = nom === "accueil" ? "bienvenue" : nom;
    setTimeout(() => visiteAutomatique(cle), 1200);
  }
  // Vidéo de présentation : une fois par membre (enregistré sur le compte), avant les visites guidées
  const guideVuLocal = () => { try { return !!(etat.profil && localStorage.getItem("pm-guide-vu-" + etat.profil.id)); } catch { return false; } };
  const guideAVoir = () => etat.profil && etat.profil.statut === "approuve" && !etat.profil.guide_video_vu_le && !guideVuLocal();
  function ouvrirGuideVideo() {
    const g = $("#guide-video"), v = $("#guide-lecteur");
    if (!v.src) v.src = "assets/guide/guide.mp4";
    $("#guide-fin").hidden = true; g.hidden = false; document.documentElement.classList.add("visite-active");
    try { v.currentTime = 0; } catch { /* pas encore chargée */ }
    const p = v.play(); if (p && p.catch) p.catch(() => { v.controls = true; });
  }
  async function fermerGuideVideo() {
    const v = $("#guide-lecteur"); v.pause();
    $("#guide-video").hidden = true; document.documentElement.classList.remove("visite-active");
    if (etat.profil && !etat.profil.guide_video_vu_le) {
      try { localStorage.setItem("pm-guide-vu-" + etat.profil.id, "1"); } catch { /* facultatif */ }
      etat.profil.guide_video_vu_le = new Date().toISOString();
      sb.rpc("marquer_guide_video").then(() => {}, () => {});
      visiteDeVue(etat.vue || "accueil"); // ensuite, la visite guidée habituelle s'il y a lieu
    }
  }
  function guideVideoAutomatique() {
    if (!guideAVoir() || !$("#guide-video").hidden || !$("#visite").hidden) return false;
    if (["#consent-voile", "#avert-voile", "#nouv-voile", "#etat-voile", "#intro", "#fp-voile"].some((q) => { const x = $(q); return x && !x.hidden; })) return false;
    ouvrirGuideVideo(); return true;
  }
  $("#guide-lecteur").addEventListener("ended", () => { $("#guide-fin").hidden = false; });
  $("#guide-passer").addEventListener("click", fermerGuideVideo);
  $("#guide-commencer").addEventListener("click", fermerGuideVideo);
  $("#guide-revoir").addEventListener("click", () => { $("#guide-fin").hidden = true; const v = $("#guide-lecteur"); v.currentTime = 0; v.play().catch(() => {}); });
  $("#rg-guide-video").addEventListener("click", ouvrirGuideVideo);
  // Réglages › Visite guidée
  function rendreVisitesReglages() {
    $("#rg-visites-auto").checked = visitesAuto();
    const faites = lireVisites();
    $("#rg-visites-liste").innerHTML = Object.entries(VISITES).filter(([, v]) => !v.sq || estSQ()).map(([k, v]) => `<button type="button" data-revoir="${k}"><span>${esc(v.titre)}</span><small>${faites[k] ? "Vue" : "Pas encore vue"} · ${v.etapes.length} étape${v.etapes.length > 1 ? "s" : ""}</small><i>›</i></button>`).join("");
    $$("[data-revoir]").forEach((b) => b.addEventListener("click", () => {
      const k = b.dataset.revoir;
      if (k === "jour") { afficherVue("horaire"); setTimeout(() => { ouvrirJour(aujourdhuiISO()); setTimeout(() => lancerVisite("jour", true), 500); }, 900); }
      else if (k === "remuneration") { afficherVue("horaire"); setTimeout(() => { const t = $("[data-hr-vue='stats']"); if (t) t.click(); setTimeout(() => lancerVisite("remuneration", true), 900); }, 900); }
      else lancerVisite(k, true);
    }));
  }
  $("#rg-visites-auto").addEventListener("change", () => { try { localStorage.setItem("pm-visites-auto", $("#rg-visites-auto").checked ? "1" : "0"); } catch { /* facultatif */ } });
  $("#rg-visites-tout").addEventListener("click", () => { try { localStorage.removeItem("pm-visites"); localStorage.setItem("pm-visites-auto", "1"); } catch { /* facultatif */ } rendreVisitesReglages(); lancerVisite("bienvenue", true); });

  /* ---------------- Horaire du poste et temps supplémentaire (membres de la SQ) ----------------
     Un membre publie l'horaire du poste (lu d'une photo, sur l'appareil, puis corrigé). Les quarts de TS sont offerts aux
     membres du poste, qui s'inscrivent avec leur matricule. Un membre approuve (le mercredi) : les retenus sont avisés et
     le quart s'ajoute à leur horaire personnel. Tout passe par des fonctions du serveur qui vérifient le poste. */
  const hp = { debut: null, quarts: [], de: null, a: null, chargement: null, tsVue: "offert", hMois: null };
  // TS du poste : historique par mois (conservé après la suppression hebdomadaire de l'horaire)
  async function rendreTsPoste() {
    if (!hp.hMois) hp.hMois = aujourdhuiISO().slice(0, 7) + "-01";
    const d = new Date(hp.hMois + "T12:00");
    const fin = isoDe(jourUTC(isoPlus(hp.hMois, 32).slice(0, 7) + "-01") - 1);
    $("#hph-mois").textContent = d.toLocaleDateString("fr-CA", { month: "long", year: "numeric" });
    $("#hph-liste").innerHTML = `<p class="aide">Chargement…</p>`;
    const { data, error } = await sb.rpc("ts_poste_historique", { p_debut: hp.hMois, p_fin: fin });
    if (error) { $("#hph-liste").innerHTML = ""; return toast(traduireErreur(error)); }
    const l = data || [];
    const heures = (q) => (q.debut && q.fin ? dureeH([q.debut, q.fin]) : 0);
    const attribues = l.filter((q) => q.statut === "attribue");
    const hTot = attribues.reduce((s, q) => s + heures(q) * Math.max(1, (q.retenus || []).length), 0);
    $("#hph-resume").innerHTML = l.length ? `<span><b>${l.length}</b> quart${l.length > 1 ? "s" : ""} de TS</span><span><b>${attribues.length}</b> attribué${attribues.length > 1 ? "s" : ""}</span>${hTot ? `<span><b>${fmtH(hTot)}</b> attribuées</span>` : ""}` : "";
    const auj = aujourdhuiISO();
    $("#hph-liste").innerHTML = l.length ? l.map((q) => {
      const etatTs = q.statut === "attribue" ? `<span class="hp-etat ok">Attribué</span>` : q.jour < auj ? `<span class="hp-etat">Non attribué</span>` : `<span class="hp-etat inscrit">Ouvert</span>`;
      return `<article class="panneau hp-carte"><div class="hp-carte-tete"><b>${esc(jourLong(q.jour))}</b>${etatTs}</div>
        <p>${esc(heuresQ(q))} · ${esc(q.code)} · ${q.places} place${q.places > 1 ? "s" : ""} · ${q.inscrits} inscrit${q.inscrits > 1 ? "s" : ""}</p>
        ${(q.retenus || []).length ? `<p>Matricule${q.retenus.length > 1 ? "s" : ""} retenu${q.retenus.length > 1 ? "s" : ""} : <b>${q.retenus.map(esc).join(", ")}</b></p>` : ""}</article>`;
    }).join("") : `<p class="vide">Aucun temps supplémentaire ce mois-ci.</p>`;
  }
  function choisirTsVue(v) {
    hp.tsVue = v;
    $$("[data-hp-tsvue]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.hpTsvue === v)));
    $("#hp-ts-poste").hidden = v !== "poste"; $("#hp-ts-offert").hidden = v === "poste";
    if (v === "poste") rendreTsPoste();
  }
  $$("[data-hp-tsvue]").forEach((b) => b.addEventListener("click", () => choisirTsVue(b.dataset.hpTsvue)));
  $("#hph-prec").addEventListener("click", () => { hp.hMois = isoPlus(hp.hMois, -1).slice(0, 7) + "-01"; rendreTsPoste(); });
  $("#hph-suiv").addEventListener("click", () => { hp.hMois = isoPlus(hp.hMois, 32).slice(0, 7) + "-01"; rendreTsPoste(); });
  const jourLong = (iso) => new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
  const jourCourt = (iso) => new Date(iso + "T12:00").toLocaleDateString("fr-CA", { weekday: "short", day: "numeric", month: "short" });
  /* ---- Horaire du poste : page claire (grille jours × relèves) et PDF 8½ × 14 à afficher au poste ---- */
  const hexDe = (c) => "#" + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  const rgbDe = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const NOMS_RELEVES = { J: "Jour", S: "Soir", N: "Nuit", X: "TS attribués" };
  // heures d'une case : une seule ligne si tous ont les mêmes heures (différentes de la relève), sinon par personne
  const heuresCase = (r, liste) => { const hs = [...new Set(liste.filter((c) => c.debut).map((c) => `${c.debut}–${c.fin}`))]; return hs.length === 1 && hs[0] !== r.heures && liste.every((c) => c.debut) ? hs[0] : null; };
  function grilleHoraire(p) {
    const jours = []; for (let d = p.debut; d <= p.fin && jours.length < 14; d = isoPlus(d, 1)) jours.push(d);
    const nomDe = new Map(p.agents.map((a) => [normMat(a.matricule), (a.nom || "").split(" ").slice(-1)[0]]));
    const parCode = new Map();
    for (const q of p.quarts || []) {
      if (!q.matricule) continue;
      const c = /^[JSN]$/.test(q.code) ? q.code : q.code === "X" ? "X" : q.code || "?";
      if (!parCode.has(c)) parCode.set(c, { code: c, cases: Object.fromEntries(jours.map((j) => [j, []])), heures: {} });
      const r = parCode.get(c); if (!r.cases[q.jour]) continue;
      r.cases[q.jour].push({ mat: q.matricule, nom: nomDe.get(normMat(q.matricule)) || "", debut: q.debut || "", fin: q.fin || "", cat: q.cat });
      const h = `${q.debut || ""}–${q.fin || ""}`; r.heures[h] = (r.heures[h] || 0) + 1;
    }
    const ordre = { J: 0, S: 1, N: 2, X: 3 };
    const releves = [...parCode.values()].sort((a, b) => (ordre[a.code] ?? 9) - (ordre[b.code] ?? 9)).map((r) => {
      const h = Object.keys(r.heures).sort((a, b) => r.heures[b] - r.heures[a])[0] || "";
      for (const j of jours) r.cases[j].sort((a, b) => (a.debut + a.mat).localeCompare(b.debut + b.mat));
      return { ...r, nom: NOMS_RELEVES[r.code] || `Code ${r.code}`, heures: h };
    });
    const ts = Object.fromEntries(jours.map((j) => [j, (hb.ts || []).filter((t) => t.jour === j).map((t) => ({ debut: t.debut, fin: t.fin, places: t.places, inscrits: t.inscrits.length, cat: t.cat }))]));
    const cats = (p.categories || []).filter((c) => c && c.coul);
    // minimums : combien de policiers couvrent toute la plage (même jour; la nuit, avant midi = après minuit)
    const mn = (h, nuit) => { const [a, b] = String(h || "0:0").split(":").map(Number); const v = a * 60 + (b || 0); return nuit && v < 720 ? v + 1440 : v; };
    const plage = (d, f, nuit) => { const a = mn(d, nuit); let b = mn(f, nuit); if (b <= a) b += 1440; return [a, b]; };
    for (const r of releves) r.req = Object.fromEntries(jours.map((j) => [j, []]));
    for (const e of p.effectifs || []) {
      const r = releves.find((x) => x.code === e.code); if (!r || !r.req[e.jour]) continue;
      const nuit = e.code === "N", [a, b] = plage(e.debut, e.fin, nuit);
      const n = (p.quarts || []).filter((q) => q.matricule && q.jour === e.jour && q.debut && q.fin && (() => { const [x, y] = plage(q.debut, q.fin, nuit); return x <= a && y >= b; })()).length;
      r.req[e.jour].push({ debut: e.debut, fin: e.fin, requis: e.n, n });
    }
    for (const r of releves) for (const j of jours) r.req[j].sort((u, v) => mn(u.debut, r.code === "N") - mn(v.debut, r.code === "N"));
    return { jours, releves, ts, aTs: (hb.ts || []).length > 0, cats, aReq: (p.effectifs || []).length > 0 };
  }
  const hMin = (h) => String(h || "").replace(/^0(\d)/, "$1").replace(":00", " h").replace(":", " h ");
  const heuresTxtCourt = (h) => { const [a, b] = h.split("–"); return a && b ? `${hMin(a)} – ${hMin(b)}` : ""; };
  const catOk = (g, i) => i !== undefined && i !== null && !!g.cats[i];
  function htmlGrilleHoraire(p) {
    const g = grilleHoraire(p);
    if (!g.releves.length) return "";
    const jourT = (j) => { const d = new Date(j + "T12:00"); return `<b>${d.toLocaleDateString("fr-CA", { weekday: "short" }).replace(".", "")}</b><span>${d.getDate()} ${d.toLocaleDateString("fr-CA", { month: "short" }).replace(".", "")}</span>`; };
    return `<section class="hp-poste">
      <div class="hp-tete"><div><h3>Horaire du poste</h3><p class="aide">${esc(jourCourt(p.debut))} au ${esc(jourCourt(p.fin))}${etat.profil && etat.profil.unite ? " · " + esc(etat.profil.unite) : ""}</p></div>
        <button type="button" class="btn-secondaire hp-pdf" id="hp-pdf"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 3h9l4 4v14H6zM15 3v4h4M9 13h6M9 17h6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg> PDF 8½ × 14</button></div>
      ${g.cats.length ? `<ol class="hp-cats">${g.cats.map((c, i) => `<li style="--cat:${hexDe(c.coul)}" class="${0.299 * c.coul[0] + 0.587 * c.coul[1] + 0.114 * c.coul[2] > 150 ? "" : "hp-fonce"}">${esc(c.nom)}</li>`).join("")}</ol>` : ""}
      <div class="hp-defile"><table class="hp-table"><thead><tr><th></th>${g.jours.map((j) => `<th class="${[0, 6].includes(new Date(j + "T12:00").getDay()) ? "hp-fds" : ""}">${jourT(j)}</th>`).join("")}</tr></thead><tbody>
      ${g.releves.map((r) => `<tr class="hp-r hp-${esc(r.code)}"><th><b>${esc(r.nom)}</b><small>${esc(heuresTxtCourt(r.heures))}</small></th>${g.jours.map((j) => { const hc = heuresCase(r, r.cases[j]); return `<td>${(r.req || {})[j] ? r.req[j].map((e) => `<div class="hp-req ${e.n >= e.requis ? "ok" : "manque"}">${esc(heuresTxtCourt(`${e.debut}–${e.fin}`))} <b>${e.n}/${e.requis}</b>${e.n < e.requis ? ` <span>manque ${e.requis - e.n}</span>` : " ✓"}</div>`).join("") : ""}${hc ? `<div class="hp-hcase">${esc(heuresTxtCourt(hc))}</div>` : ""}${r.cases[j].map((c) => `<div class="hp-agent${catOk(g, c.cat) ? " hp-cat" : ""}"${catOk(g, c.cat) ? ` style="--cat:${hexDe(g.cats[c.cat].coul)}"` : ""}><b>${esc(c.mat)}</b>${c.nom ? `<small>${esc(c.nom)}</small>` : ""}${!hc && `${c.debut}–${c.fin}` !== r.heures && c.debut ? `<em>${esc(heuresTxtCourt(`${c.debut}–${c.fin}`))}</em>` : ""}</div>`).join("")}</td>`; }).join("")}</tr>`).join("")}
      ${g.aTs ? `<tr class="hp-r hp-tsoff"><th><b>TS offerts</b><small>inscriptions</small></th>${g.jours.map((j) => `<td>${g.ts[j].map((t) => `<div class="hp-ts"${catOk(g, t.cat) ? ` style="--cat:${hexDe(g.cats[t.cat].coul)}"` : ""}>${catOk(g, t.cat) ? `<i class="hp-num"></i>` : ""}${esc(heuresTxtCourt(`${t.debut}–${t.fin}`))}${t.places > 1 ? ` × ${t.places}` : ""}</div>`).join("")}</td>`).join("")}</tr>` : ""}
      </tbody></table></div>
      <p class="aide hp-note">Faites défiler de côté pour voir toute la semaine. Matricules lus sur la photo : vérifiez avant d'afficher.</p>
    </section>`;
  }
  let jsPdfCharge = null;
  const chargerJsPdf = () => jsPdfCharge || (jsPdfCharge = new Promise((ok, ko) => {
    if (window.jspdf) return ok(window.jspdf);
    const sc2 = document.createElement("script"); sc2.src = "assets/lib/jspdf-2.5.1.umd.min.js"; sc2.async = true;
    sc2.onload = () => ok(window.jspdf); sc2.onerror = () => { jsPdfCharge = null; ko(new Error("module PDF indisponible")); };
    document.head.appendChild(sc2);
  }));
  /* ---- Thème du PDF selon la saison et les fêtes de la semaine affichée (comme le décor du site) ---- */
  function paquesDe(a) { // dimanche de Pâques (calcul grégorien)
    const b = a % 19, c = Math.floor(a / 100), d = a % 100, e = Math.floor(c / 4), f = c % 4, g = Math.floor((c + 8) / 25), h = Math.floor((c - g + 1) / 3);
    const i = (19 * b + c - e - h + 15) % 30, k = Math.floor(d / 4), l = d % 4, m = (32 + 2 * f + 2 * k - i - l) % 7, n = Math.floor((b + 11 * i + 22 * m) / 451);
    const mois = Math.floor((i + m - 7 * n + 114) / 31), jour = ((i + m - 7 * n + 114) % 31) + 1;
    return `${a}-${String(mois).padStart(2, "0")}-${String(jour).padStart(2, "0")}`;
  }
  const nieme = (a, mois, jsem, n) => { const d = new Date(a, mois - 1, 1, 12); while (d.getDay() !== jsem) d.setDate(d.getDate() + 1); d.setDate(d.getDate() + 7 * (n - 1)); return d.toISOString().slice(0, 10); };
  function fetesDe(a) {
    const pq = paquesDe(a), pat = (() => { const d = new Date(a, 4, 24, 12); while (d.getDay() !== 1) d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); })();
    return {
      [`${a}-01-01`]: "Jour de l'An", [`${a}-02-14`]: "Saint-Valentin", [isoPlus(pq, -2)]: "Vendredi saint", [pq]: "Pâques", [isoPlus(pq, 1)]: "Lundi de Pâques",
      [nieme(a, 5, 0, 2)]: "Fête des mères", [pat]: "Patriotes", [nieme(a, 6, 0, 3)]: "Fête des pères", [`${a}-06-24`]: "Fête nationale", [`${a}-07-01`]: "Fête du Canada",
      [nieme(a, 9, 1, 1)]: "Fête du Travail", [nieme(a, 10, 1, 2)]: "Action de grâce", [`${a}-10-31`]: "Halloween", [`${a}-11-11`]: "Jour du Souvenir",
      [`${a}-12-24`]: "Réveillon", [`${a}-12-25`]: "Noël", [`${a}-12-26`]: "Lendemain de Noël", [`${a}-12-31`]: "Veille du jour de l'An",
    };
  }
  const feteDu = (iso) => fetesDe(+iso.slice(0, 4))[iso] || "";
  const THEMES_PDF = {
    noel: { haut: [20, 66, 50], bas: [8, 30, 24], accent: [236, 186, 64], encre: [10, 34, 26], sous: [200, 226, 214], voeu: "Joyeuses Fêtes", motifs: ["guirlande", "flocons", "etoiles"], embleme: "sapin" },
    nouvelan: { haut: [30, 26, 72], bas: [8, 8, 26], accent: [240, 196, 90], encre: [12, 10, 36], sous: [206, 204, 236], voeu: "Bonne année", motifs: ["feux", "confettis", "etoiles"], embleme: "etoile" },
    hiver: { haut: [30, 70, 120], bas: [12, 30, 60], accent: [150, 212, 246], encre: [12, 30, 60], sous: [204, 224, 244], voeu: "Bon hiver, soyez prudents", motifs: ["flocons"], embleme: "flocon" },
    valentin: { haut: [150, 26, 62], bas: [74, 10, 32], accent: [255, 170, 190], encre: [74, 10, 32], sous: [255, 214, 224], voeu: "Bonne Saint-Valentin", motifs: ["coeurs"], embleme: "coeur" },
    paques: { haut: [110, 84, 168], bas: [62, 44, 108], accent: [252, 220, 120], encre: [52, 36, 92], sous: [228, 218, 250], voeu: "Joyeuses Pâques", motifs: ["oeufs", "petales"], embleme: "oeuf" },
    printemps: { haut: [46, 120, 96], bas: [20, 66, 54], accent: [248, 184, 204], encre: [18, 60, 48], sous: [210, 238, 226], voeu: "Bon printemps", motifs: ["petales"], embleme: "fleur" },
    fetenationale: { haut: [0, 74, 170], bas: [0, 34, 100], accent: [255, 255, 255], encre: [0, 40, 110], sous: [206, 224, 255], voeu: "Bonne Fête nationale", motifs: ["feux", "lys"], embleme: "lys" },
    canada: { haut: [196, 26, 36], bas: [120, 10, 20], accent: [255, 255, 255], encre: [120, 10, 20], sous: [255, 216, 216], voeu: "Bonne fête du Canada", motifs: ["erables", "feux"], embleme: "erable" },
    ete: { haut: [32, 44, 104], bas: [226, 116, 66], accent: [255, 206, 96], encre: [40, 30, 70], sous: [255, 232, 210], voeu: "Bon été", motifs: ["soleil", "lucioles"], embleme: "soleil" },
    automne: { haut: [104, 40, 22], bas: [46, 18, 12], accent: [246, 150, 48], encre: [56, 22, 14], sous: [246, 216, 196], voeu: "Bel automne", motifs: ["erables"], embleme: "erable" },
    halloween: { haut: [54, 20, 84], bas: [16, 8, 30], accent: [255, 136, 24], encre: [30, 12, 50], sous: [226, 206, 246], voeu: "Joyeuse Halloween", motifs: ["lune", "chauvesouris", "citrouilles"], embleme: "citrouille" },
    souvenir: { haut: [44, 44, 52], bas: [16, 16, 20], accent: [214, 36, 46], encre: [20, 20, 26], sous: [214, 214, 222], voeu: "Nous nous souviendrons", motifs: ["coquelicots"], embleme: "coquelicot" },
  };
  function themePdf(iso) {
    let force = null; try { force = localStorage.getItem("pm-pdf-theme"); } catch {} // essais seulement
    if (force && THEMES_PDF[force]) return { cle: force, ...THEMES_PDF[force] };
    const a = +iso.slice(0, 4), v = +iso.slice(5, 7) * 100 + +iso.slice(8, 10), pq = paquesDe(a);
    let cle;
    if (v >= 1229 || v <= 103) cle = "nouvelan";
    else if (v >= 1115 || v <= 106) cle = "noel";
    else if (v >= 208 && v <= 215) cle = "valentin";
    else if (iso >= isoPlus(pq, -6) && iso <= isoPlus(pq, 1)) cle = "paques";
    else if (v >= 618 && v <= 625) cle = "fetenationale";
    else if (v >= 626 && v <= 703) cle = "canada";
    else if (v >= 1022 && v <= 1031) cle = "halloween";
    else if (v >= 1104 && v <= 1111) cle = "souvenir";
    else cle = v <= 319 ? "hiver" : v <= 620 ? "printemps" : v <= 921 ? "ete" : "automne";
    const t = { cle, ...THEMES_PDF[cle] };
    if (cle === "nouvelan") t.voeu = `Bonne année ${v >= 1229 ? a + 1 : a}`;
    return t;
  }
  // Motifs dessinés en vectoriel (net à l'impression, aucune image)
  function motifsPdf(doc) {
    const poly = (pts, st) => { const d = []; for (let i = 1; i < pts.length; i++) d.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]); doc.lines(d, pts[0][0], pts[0][1], [1, 1], st || "F", true); };
    const forme = (base, x, y, s, rot = 0) => base.map(([a, b]) => [x + (a * Math.cos(rot) - b * Math.sin(rot)) * s, y + (a * Math.sin(rot) + b * Math.cos(rot)) * s]);
    const ERABLE = [[0, -1], [0.12, -0.62], [0.32, -0.72], [0.26, -0.32], [0.62, -0.5], [0.55, -0.32], [0.85, -0.22], [0.62, -0.02], [0.72, 0.14], [0.3, 0.1], [0.34, 0.32], [0.05, 0.22], [0.05, 0.62], [-0.05, 0.62], [-0.05, 0.22], [-0.34, 0.32], [-0.3, 0.1], [-0.72, 0.14], [-0.62, -0.02], [-0.85, -0.22], [-0.55, -0.32], [-0.62, -0.5], [-0.26, -0.32], [-0.32, -0.72], [-0.12, -0.62]];
    const CHAUVE = [[-1, -0.1], [-0.55, -0.38], [-0.16, -0.12], [-0.09, -0.3], [0, -0.16], [0.09, -0.3], [0.16, -0.12], [0.55, -0.38], [1, -0.1], [0.72, 0.04], [0.52, 0], [0.36, 0.16], [0.16, 0.06], [0, 0.22], [-0.16, 0.06], [-0.36, 0.16], [-0.52, 0], [-0.72, 0.04]];
    const LYS = [[0, -1], [0.16, -0.7], [0.18, -0.35], [0.08, -0.05], [0.3, -0.12], [0.5, -0.5], [0.78, -0.55], [0.9, -0.3], [0.72, -0.08], [0.6, -0.2], [0.58, 0.05], [0.25, 0.18], [0.12, 0.18], [0.2, 0.45], [0.38, 0.62], [0.14, 0.64], [0, 0.5], [-0.14, 0.64], [-0.38, 0.62], [-0.2, 0.45], [-0.12, 0.18], [-0.25, 0.18], [-0.58, 0.05], [-0.6, -0.2], [-0.72, -0.08], [-0.9, -0.3], [-0.78, -0.55], [-0.5, -0.5], [-0.3, -0.12], [-0.08, -0.05], [-0.18, -0.35], [-0.16, -0.7]];
    const etoile = (x, y, r, rot = -Math.PI / 2) => poly(Array.from({ length: 10 }, (_, i) => { const a = rot + (i * Math.PI) / 5, R = i % 2 ? r * 0.42 : r; return [x + Math.cos(a) * R, y + Math.sin(a) * R]; }));
    const coeur = (x, y, s) => poly(Array.from({ length: 28 }, (_, i) => { const t = (i / 28) * Math.PI * 2; return [x + (16 * Math.sin(t) ** 3) / 17 * s, y - (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17 * s]; }));
    const ellipseR = (x, y, rx, ry, rot) => poly(Array.from({ length: 20 }, (_, i) => { const t = (i / 20) * Math.PI * 2, a = Math.cos(t) * rx, b = Math.sin(t) * ry; return [x + a * Math.cos(rot) - b * Math.sin(rot), y + a * Math.sin(rot) + b * Math.cos(rot)]; }));
    const flocon = (x, y, r, rot) => { doc.setLineCap("round"); for (let i = 0; i < 6; i++) { const a = rot + (i * Math.PI) / 3, dx = Math.cos(a), dy = Math.sin(a); doc.line(x, y, x + dx * r, y + dy * r); const bx = x + dx * r * 0.55, by = y + dy * r * 0.55; doc.line(bx, by, bx + Math.cos(a + 0.7) * r * 0.32, by + Math.sin(a + 0.7) * r * 0.32); doc.line(bx, by, bx + Math.cos(a - 0.7) * r * 0.32, by + Math.sin(a - 0.7) * r * 0.32); } doc.setLineCap("butt"); };
    const feu = (x, y, r, coul, n = 14) => { doc.setDrawColor(...coul); doc.setFillColor(...coul); doc.setLineCap("round"); for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; doc.setLineWidth(0.9); doc.line(x + Math.cos(a) * r * 0.3, y + Math.sin(a) * r * 0.3, x + Math.cos(a) * r * 0.85, y + Math.sin(a) * r * 0.85); doc.circle(x + Math.cos(a) * r, y + Math.sin(a) * r, 1.1, "F"); } doc.setLineCap("butt"); };
    const citrouille = (x, y, s) => { doc.setFillColor(236, 118, 20); doc.ellipse(x - s * 0.42, y, s * 0.55, s * 0.72, "F"); doc.ellipse(x + s * 0.42, y, s * 0.55, s * 0.72, "F"); doc.setFillColor(250, 140, 34); doc.ellipse(x, y, s * 0.6, s * 0.78, "F"); doc.setFillColor(70, 120, 40); doc.rect(x - s * 0.08, y - s * 1.02, s * 0.16, s * 0.3, "F"); doc.setFillColor(40, 18, 8); poly([[x - s * 0.36, y - s * 0.12], [x - s * 0.16, y - s * 0.12], [x - s * 0.26, y - s * 0.32]]); poly([[x + s * 0.16, y - s * 0.12], [x + s * 0.36, y - s * 0.12], [x + s * 0.26, y - s * 0.32]]); poly([[x - s * 0.36, y + s * 0.18], [x + s * 0.36, y + s * 0.18], [x + s * 0.2, y + s * 0.4], [x, y + s * 0.3], [x - s * 0.2, y + s * 0.4]]); };
    const coquelicot = (x, y, s) => { doc.setFillColor(214, 30, 40); for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2 + 0.4; doc.circle(x + Math.cos(a) * s * 0.42, y + Math.sin(a) * s * 0.42, s * 0.55, "F"); } doc.setFillColor(20, 20, 20); doc.circle(x, y, s * 0.24, "F"); };
    const oeuf = (x, y, s, c, rot) => { doc.setFillColor(...c); ellipseR(x, y, s * 0.72, s, rot); doc.setDrawColor(255, 255, 255); doc.setLineWidth(1); const a = Math.cos(rot), b = Math.sin(rot); for (const k of [-0.2, 0.15]) doc.line(x - a * s * 0.68 - b * k * s, y - b * s * 0.68 + a * k * s, x + a * s * 0.68 - b * k * s, y + b * s * 0.68 + a * k * s); };
    const sapin = (x, y, s, c) => { doc.setFillColor(...c); for (const [w, yy] of [[0.55, -0.55], [0.75, -0.15], [0.95, 0.25]]) poly([[x, y + (yy - 0.55) * s], [x + w * s, y + (yy + 0.2) * s], [x - w * s, y + (yy + 0.2) * s]]); doc.rect(x - 0.12 * s, y + 0.45 * s, 0.24 * s, 0.28 * s, "F"); };
    return { poly, forme, ERABLE, CHAUVE, LYS, etoile, coeur, ellipseR, flocon, feu, citrouille, coquelicot, oeuf, sapin };
  }
  function hasardPdf(graine) { let a = 0; for (const c of graine) a = (Math.imul(a ^ c.charCodeAt(0), 2654435761) >>> 0); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // décor du bandeau : W × Hb, motifs semés au hasard (toujours les mêmes pour une même semaine)
  function decorPdf(doc, th, W, Hb, graine, opa) {
    const f = motifsPdf(doc), r = hasardPdf(graine), h = (a, b) => a + r() * (b - a);
    // jamais sur le titre ni sur les dates
    const libre = (x, y) => !(x > 10 && x < 470 && y > 16 && y < 92) && !(x > W - 330 && y > 30 && y < 92);
    const zone = () => { for (let n = 0; n < 40; n++) { const x = r() < 0.6 ? h(470, W - 330) : h(0, W), y = h(6, Hb - 8); if (libre(x, y)) return [x, y]; } return [h(480, W - 340), h(10, Hb - 10)]; };
    const blanc = [255, 255, 255];
    for (const m of th.motifs) {
      if (m === "flocons") { doc.setDrawColor(...blanc); for (let i = 0; i < 26; i++) { const [x, y] = zone(), s = h(3, 11); opa(h(0.12, 0.45)); doc.setLineWidth(s > 7 ? 0.9 : 0.6); if (s > 6) f.flocon(x, y, s, h(0, 1)); else { doc.setFillColor(...blanc); doc.circle(x, y, s * 0.22, "F"); } } }
      else if (m === "etoiles") { for (let i = 0; i < 14; i++) { const [x, y] = zone(); opa(h(0.35, 0.9)); doc.setFillColor(...th.accent); f.etoile(x, y, h(1.6, 4.2)); } }
      else if (m === "guirlande") {
        const couls = [[232, 54, 54], th.accent, [64, 190, 110], [80, 160, 255], [255, 140, 60]];
        const swag = 128, base = Hb - 13, sag = 9; let k = 0; opa(0.85); doc.setDrawColor(20, 40, 30); doc.setLineWidth(0.9);
        for (let x0 = -swag / 2; x0 < W; x0 += swag) {
          const pts = Array.from({ length: 17 }, (_, i) => [x0 + (i / 16) * swag, base + Math.sin((i / 16) * Math.PI) * sag]);
          for (let i = 1; i < pts.length; i++) doc.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
          for (const t of [0.17, 0.39, 0.61, 0.83]) {
            const bx = x0 + t * swag, by = base + Math.sin(t * Math.PI) * sag, c = couls[k++ % couls.length];
            opa(0.28); doc.setFillColor(...c); doc.circle(bx, by + 5.5, 6.5, "F");
            opa(1); doc.setFillColor(...c); doc.ellipse(bx, by + 5.5, 2.6, 3.7, "F"); doc.setFillColor(190, 190, 170); doc.rect(bx - 1.6, by + 0.6, 3.2, 2, "F");
            opa(0.7); doc.setFillColor(255, 255, 255); doc.circle(bx - 0.8, by + 4.4, 0.7, "F"); opa(0.85);
          }
        }
      }
      else if (m === "feux") { const couls = th.cle === "fetenationale" ? [blanc, [140, 190, 255], blanc] : th.cle === "canada" ? [blanc, [255, 200, 200]] : [th.accent, [255, 120, 160], [120, 220, 255], blanc]; for (let i = 0; i < 7; i++) { const [x, y] = zone(); opa(h(0.35, 0.75)); f.feu(x, y, h(9, 20), couls[i % couls.length], 12 + Math.floor(r() * 6)); } }
      else if (m === "confettis") { const couls = [th.accent, [255, 110, 150], [110, 210, 255], [160, 255, 170], blanc]; for (let i = 0; i < 40; i++) { const [x, y] = zone(); opa(h(0.5, 0.9)); doc.setFillColor(...couls[i % couls.length]); f.poly(f.forme([[-1, -0.4], [1, -0.4], [1, 0.4], [-1, 0.4]], x, y, h(2, 3.6), h(0, 3.14))); } }
      else if (m === "coeurs") { for (let i = 0; i < 18; i++) { const [x, y] = zone(); opa(h(0.18, 0.6)); doc.setFillColor(...(i % 3 ? th.accent : blanc)); f.coeur(x, y, h(3.5, 10)); } }
      else if (m === "petales") { const couls = th.cle === "paques" ? [[255, 214, 230], [255, 244, 200], [214, 240, 220]] : [[248, 184, 204], [252, 214, 224], blanc]; for (let i = 0; i < 26; i++) { const [x, y] = zone(); opa(h(0.35, 0.8)); doc.setFillColor(...couls[i % couls.length]); f.ellipseR(x, y, h(2.2, 4), h(1.2, 2.2), h(0, 3.14)); } }
      else if (m === "oeufs") { const couls = [[255, 196, 214], [180, 226, 255], [255, 236, 150], [190, 240, 190]]; for (let i = 0; i < 7; i++) { const x = h(460, W - 300), y = h(22, Hb - 22); opa(0.9); f.oeuf(x, y, h(7, 12), couls[i % 4], h(-0.5, 0.5)); } }
      else if (m === "erables") { const couls = th.cle === "canada" ? [blanc] : [[217, 72, 28], [232, 121, 42], [192, 57, 43], [242, 163, 58], [169, 58, 31]]; for (let i = 0; i < 16; i++) { const [x, y] = zone(); opa(th.cle === "canada" ? h(0.15, 0.4) : h(0.55, 0.9)); doc.setFillColor(...couls[i % couls.length]); f.poly(f.forme(f.ERABLE, x, y, h(6, 15), h(-0.8, 0.8))); } }
      else if (m === "lys") { doc.setFillColor(...blanc); for (let i = 0; i < 6; i++) { const [x, y] = zone(); opa(h(0.12, 0.3)); f.poly(f.forme(f.LYS, x, y, h(9, 16), 0)); } }
      else if (m === "lucioles") { for (let i = 0; i < 30; i++) { const [x, y] = zone(); doc.setFillColor(255, 236, 140); opa(0.08); doc.circle(x, y, 6, "F"); opa(0.18); doc.circle(x, y, 3, "F"); opa(0.95); doc.circle(x, y, 1.1, "F"); } }
      else if (m === "soleil") { doc.setFillColor(255, 214, 110); for (const [rr, o] of [[64, 0.08], [46, 0.12], [32, 0.2], [22, 0.9]]) { opa(o); doc.circle(W * 0.56, Hb + 6, rr, "F"); } }
      else if (m === "lune") { opa(0.12); doc.setFillColor(255, 240, 200); doc.circle(W * 0.55, 40, 40, "F"); opa(0.95); doc.circle(W * 0.55, 40, 24, "F"); }
      else if (m === "chauvesouris") { doc.setFillColor(12, 6, 20); for (let i = 0; i < 9; i++) { const [x, y] = zone(); opa(h(0.6, 0.95)); f.poly(f.forme(f.CHAUVE, x, y, h(7, 14), h(-0.3, 0.3))); } }
      else if (m === "citrouilles") { for (let i = 0; i < 4; i++) { opa(1); f.citrouille(470 + i * 70 + h(-10, 10), Hb - 16 + h(-3, 2), h(9, 13)); } }
      else if (m === "coquelicots") { for (let i = 0; i < 9; i++) { const [x, y] = zone(); opa(h(0.55, 0.95)); f.coquelicot(x, y, h(5, 10)); } }
    }
    opa(1);
  }
  function emblemePdf(doc, th, x, y, s, coul) {
    const f = motifsPdf(doc); doc.setFillColor(...coul); doc.setDrawColor(...coul);
    switch (th.embleme) {
      case "sapin": f.sapin(x, y, s, coul); doc.setFillColor(...th.accent); f.etoile(x, y - 1.15 * s, s * 0.28); break;
      case "etoile": f.etoile(x, y, s); break;
      case "flocon": doc.setLineWidth(1.2); f.flocon(x, y, s, 0); break;
      case "coeur": f.coeur(x, y, s); break;
      case "oeuf": f.oeuf(x, y, s, coul, 0.2); break;
      case "fleur": for (let i = 0; i < 5; i++) { const a = (i * 2 * Math.PI) / 5; doc.circle(x + Math.cos(a) * s * 0.5, y + Math.sin(a) * s * 0.5, s * 0.42, "F"); } doc.setFillColor(255, 214, 90); doc.circle(x, y, s * 0.3, "F"); break;
      case "lys": f.poly(f.forme(f.LYS, x, y, s, 0)); break;
      case "erable": f.poly(f.forme(f.ERABLE, x, y, s, 0)); break;
      case "soleil": doc.circle(x, y, s * 0.5, "F"); doc.setLineWidth(1.3); doc.setLineCap("round"); for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; doc.line(x + Math.cos(a) * s * 0.72, y + Math.sin(a) * s * 0.72, x + Math.cos(a) * s, y + Math.sin(a) * s); } doc.setLineCap("butt"); break;
      case "citrouille": f.citrouille(x, y, s * 0.85); break;
      case "coquelicot": f.coquelicot(x, y, s * 0.8); break;
    }
  }
  let policesPdf = null;
  const chargerPolicesPdf = () => policesPdf || (policesPdf = Promise.all(["Overpass-Regular", "Overpass-SemiBold", "Overpass-ExtraBold", "PlexMono-SemiBold"].map(async (n) => {
    const r = await fetch(`assets/polices/pdf/${n}.ttf`); if (!r.ok) throw new Error(n);
    const o = new Uint8Array(await r.arrayBuffer()); let bin = ""; for (let i = 0; i < o.length; i += 0x8000) bin += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
    return [n, btoa(bin)];
  })).catch(() => { policesPdf = null; return null; }));
  async function pdfHoraire(p) {
    const [{ jsPDF }, polices] = await Promise.all([chargerJsPdf(), chargerPolicesPdf()]);
    const g = grilleHoraire(p);
    const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "legal" }); // 8½ × 14 po, à l'horizontale
    // polices de la marque (Overpass + IBM Plex Mono), sinon Helvetica
    const F = { r: ["helvetica", "normal"], b: ["helvetica", "bold"], x: ["helvetica", "bold"], m: ["courier", "bold"] };
    if (polices) {
      for (const [n, b64] of polices) { doc.addFileToVFS(`${n}.ttf`, b64); doc.addFont(`${n}.ttf`, n, "normal"); }
      Object.assign(F, { r: ["Overpass-Regular", "normal"], b: ["Overpass-SemiBold", "normal"], x: ["Overpass-ExtraBold", "normal"], m: ["PlexMono-SemiBold", "normal"] });
    }
    const police = (k, t, c) => { doc.setFont(...F[k]); doc.setFontSize(t); if (c) doc.setTextColor(...c); };
    // pastille numérotée d'une catégorie : sa couleur, contour un peu plus foncé, chiffre foncé ou blanc selon la clarté
    const pastille = (x, y, r, c, n) => {
      doc.setFillColor(...c); doc.setDrawColor(...c.map((v) => Math.round(v * 0.7))); doc.setLineWidth(0.6); doc.circle(x, y, r, "FD");
      // couleur seulement (comme sur la feuille), sans chiffre
    };
    const opa = (o) => doc.setGState(new doc.GState({ opacity: o }));
    const W = 1008, H = 612, M = 26, lab = 122, nJ = g.jours.length, colW = (W - 2 * M - lab) / nJ;
    const MARINE = [16, 27, 52], OR = [245, 176, 30], ENCRE = [22, 32, 56], GRIS = [104, 114, 130], TRAIT = [222, 227, 235], ORANGE = [196, 92, 18];
    const TEINTES = {
      J: { fort: [226, 150, 12], pale: [255, 246, 222] }, S: { fort: [40, 104, 210], pale: [230, 239, 253] },
      N: { fort: [92, 72, 186], pale: [238, 235, 251] }, X: { fort: [206, 66, 44], pale: [253, 236, 231] },
      T: { fort: [196, 52, 36], pale: [255, 248, 246] }, "?": { fort: [96, 108, 128], pale: [241, 243, 247] },
    };
    const teinte = (c) => TEINTES[c] || TEINTES["?"];
    const unite = (etat.profil && etat.profil.unite) || "";
    const d0 = new Date(p.debut + "T12:00"), d1 = new Date(p.fin + "T12:00");
    const th = themePdf(isoPlus(p.debut, Math.floor((g.jours.length - 1) / 2)));
    const pale = (c, k = 0.86) => c.map((v) => Math.round(v + (255 - v) * k));
    const semaineIso = (d) => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
    const plage = d0.getMonth() === d1.getMonth()
      ? `${d0.getDate()} – ${d1.toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}`
      : `${d0.toLocaleDateString("fr-CA", { day: "numeric", month: "long" })} – ${d1.toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}`;
    const couper = (t, max) => { if (doc.getTextWidth(t) <= max) return t; while (t.length > 1 && doc.getTextWidth(t + "…") > max) t = t.slice(0, -1); return t + "…"; };
    // pictogrammes des relèves, dessinés (soleil, coucher, lune, horloge, plus)
    const picto = (code, cx, cy, coul) => {
      doc.setFillColor(255, 255, 255); doc.setDrawColor(255, 255, 255); doc.setLineWidth(1.3); doc.setLineCap("round");
      if (code === "J") { doc.circle(cx, cy, 3.6, "F"); for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; doc.line(cx + Math.cos(a) * 5.6, cy + Math.sin(a) * 5.6, cx + Math.cos(a) * 7.6, cy + Math.sin(a) * 7.6); } }
      else if (code === "S") { doc.circle(cx, cy + 2, 5, "F"); doc.setFillColor(...coul); doc.rect(cx - 7, cy + 2.6, 14, 6, "F"); doc.line(cx - 8, cy + 3.6, cx + 8, cy + 3.6); for (const a of [-2.4, -1.57, -0.74]) doc.line(cx + Math.cos(a) * 7, cy + 2 + Math.sin(a) * 7, cx + Math.cos(a) * 8.8, cy + 2 + Math.sin(a) * 8.8); }
      else if (code === "N") { doc.circle(cx, cy, 6, "F"); doc.setFillColor(...coul); doc.circle(cx + 3.4, cy - 2.4, 5.2, "F"); }
      else if (code === "T") { doc.circle(cx, cy, 6.5, "S"); doc.line(cx - 3, cy, cx + 3, cy); doc.line(cx, cy - 3, cx, cy + 3); }
      else { doc.circle(cx, cy, 6.5, "S"); doc.line(cx, cy, cx, cy - 4); doc.line(cx, cy, cx + 3, cy + 1.5); }
      doc.setLineCap("butt");
    };
    // ---- mise en page : hauteur des rangées calculée, puis ajustée pour remplir une seule page
    const lignes = [...g.releves.map((r) => ({ r, code: r.code })), ...(g.aTs ? [{ ts: true, code: "T" }] : [])];
    const PUCE = 17, ECART = 4, PAD = 8;
    const unites = (l) => Math.max(1, ...g.jours.map((j) => {
      if (l.ts) return g.ts[j].length;
      const hc = heuresCase(l.r, l.r.cases[j]);
      return (l.r.req && l.r.req[j] ? l.r.req[j].length * 0.72 : 0) + (hc ? 0.85 : 0) + l.r.cases[j].reduce((a, c) => a + (!hc && `${c.debut}–${c.fin}` !== l.r.heures && c.debut ? 1.55 : 1), 0);
    }));
    // légende des catégories de la feuille (sous celle des relèves), sur une ou plusieurs lignes
    const placesCats = []; let decCats = 0;
    if (g.cats.length) {
      let cx = M + 70, ry = 0; police("r", 8.2);
      g.cats.forEach((c, i) => { police("b", 8.2); const t = couper(c.nom, 280), w = doc.getTextWidth(t) + 24; if (cx + w > W - M && cx > M + 70) { cx = M + 70; ry++; } placesCats.push({ i, t, x: cx, ry }); cx += w; });
      decCats = (ry + 1) * 18 + 4;
    }
    const HAUT = 150 + decCats, BAS = 50, GOUT = 7, dispo = H - HAUT - BAS - GOUT * (lignes.length - 1);
    const besoin = lignes.map((l) => Math.max(54, PAD * 2 + unites(l) * (PUCE + ECART)));
    const total = besoin.reduce((a, b) => a + b, 0);
    const ech = total > dispo ? Math.max(0.62, dispo / total) : 1;
    const bonus = total < dispo ? Math.min(1.5, dispo / total) : 1;
    let hauteurs = besoin.map((b) => Math.max(52, b * ech * bonus));
    const surplus = hauteurs.reduce((x, h) => x + h, 0) - dispo; // les étiquettes gardent 52 pt : on reprend l'excédent sur les grandes rangées
    if (surplus > 0) { const grandes = hauteurs.reduce((x, h) => x + (h > 52 ? h - 52 : 0), 0); if (grandes > 0) hauteurs = hauteurs.map((h) => (h > 52 ? h - ((h - 52) * Math.min(1, surplus / grandes)) : h)); }
    const s = Math.min(1, ...hauteurs.map((h, i) => h / besoin[i])); // échelle des puces et du texte des cases
    const enService = g.jours.map((j) => g.releves.reduce((a, r) => a + r.cases[j].length, 0));
    const tete = () => {
      // bandeau en dégradé aux couleurs de la saison ou de la fête, décor vectoriel, filet d'accent
      const HB = 96, NB = 48;
      for (let i = 0; i < NB; i++) { const k = i / (NB - 1), c = th.haut.map((v, n) => Math.round(v + (th.bas[n] - v) * k)); doc.setFillColor(...c); doc.rect(0, (i * HB) / NB, W, HB / NB + 0.6, "F"); }
      opa(0.07); doc.setFillColor(255, 255, 255); doc.circle(W - 120, -30, 150, "F"); doc.circle(W - 40, 110, 90, "F"); opa(1);
      decorPdf(doc, th, W, HB, p.debut + th.cle, opa);
      doc.setFillColor(255, 255, 255); doc.rect(0, HB, W, 70, "F"); // rien ne déborde du bandeau
      doc.setFillColor(...th.accent); doc.rect(0, HB, W, 3.5, "F");
      // écusson
      doc.setFillColor(...th.accent); doc.roundedRect(M, 26, 40, 44, 9, 9, "F");
      doc.setFillColor(...th.encre); doc.lines([[20, 0], [0, 12], [-10, 11], [-10, -11]], M + 10, 34, [1, 1], "F", true); doc.setFillColor(...th.accent); doc.circle(M + 20, 44.5, 3.2, "F");
      police("b", 8.5, th.accent); doc.setCharSpace(2.2); doc.text("POLICE MANAGEMENT", M + 54, 34); doc.setCharSpace(0);
      police("x", 30, [255, 255, 255]); doc.text("Horaire du poste", M + 53, 62);
      if (unite) { police("r", 11.5, th.sous); doc.text(unite, M + 54, 80); }
      police("x", 22, [255, 255, 255]); doc.text(plage, W - M, 56, { align: "right" });
      const sem = `SEMAINE ${semaineIso(new Date(+d0 + 3 * 864e5))}`; police("b", 8.5); doc.setCharSpace(1.6);
      const lw = doc.getTextWidth(sem) + 18; doc.setFillColor(...th.accent); doc.roundedRect(W - M - lw, 66, lw, 17, 8.5, 8.5, "F");
      doc.setTextColor(...th.encre); doc.text(sem, W - M - lw + 9, 77.6); doc.setCharSpace(0);
      police("b", 10, th.sous); doc.text(th.voeu, W - M - lw - 10, 78.4, { align: "right" });
      // coin haut gauche de la grille : emblème et vœu de la période
      const ye = decCats; emblemePdf(doc, th, M + 14, 137 + ye, 9, th.haut);
      police("x", 9.5, ENCRE); const vl = doc.splitTextToSize(th.voeu, lab - 40);
      if (vl.length > 1) { police("x", 8.6, ENCRE); doc.text(doc.splitTextToSize(th.voeu, lab - 40).slice(0, 2), M + 30, 134 + ye); }
      else { doc.text(vl[0], M + 30, 135 + ye); police("r", 7.5, GRIS); doc.text("de Police Management", M + 30, 145 + ye); }
      // légende des relèves
      let lx = M; const ly = 112;
      for (const l of lignes) {
        const t = teinte(l.code), nom = l.ts ? "TS offerts" : l.r.nom, h = l.ts ? "inscriptions jusqu'au jeudi 17 h" : heuresTxtCourt(l.r.heures);
        police("b", 8.5); const w1 = doc.getTextWidth(nom); police("r", 8.5); const w2 = doc.getTextWidth(h);
        doc.setFillColor(...t.fort); doc.circle(lx + 4, ly - 3, 3.6, "F");
        police("b", 8.5, ENCRE); doc.text(nom, lx + 12, ly); police("r", 8.5, GRIS); doc.text(h, lx + 16 + w1, ly);
        lx += 32 + w1 + w2;
      }
      police("r", 8, ORANGE); const noteO = "En orange : heures différentes de la relève"; doc.text(noteO, W - M, ly, { align: "right" });
      if (g.aReq) {
        const x0 = W - M - doc.getTextWidth(noteO) - 14; police("b", 8);
        const t2 = "Minimum atteint", t3 = "Il manque du monde", w3 = doc.getTextWidth(t3), w2 = doc.getTextWidth(t2);
        doc.setFillColor(210, 40, 40); doc.circle(x0 - w3 - 6, ly - 3, 2.6, "F"); doc.setTextColor(180, 30, 30); doc.text(t3, x0, ly, { align: "right" });
        doc.setFillColor(34, 150, 84); doc.circle(x0 - w3 - 20 - w2 - 6, ly - 3, 2.6, "F"); doc.setTextColor(24, 110, 60); doc.text(t2, x0 - w3 - 14, ly, { align: "right" });
      }
      if (placesCats.length) {
        police("b", 7, GRIS); doc.setCharSpace(1.2); doc.text("CATÉGORIES", M, ly + 18); doc.setCharSpace(0);
        for (const pc of placesCats) {
          const yy = ly + 18 + pc.ry * 18, c = g.cats[pc.i].coul; police("b", 8.2); const w = doc.getTextWidth(pc.t) + 18;
          const clair = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 150;
          doc.setFillColor(...c); doc.setDrawColor(...c.map((v) => Math.round(v * 0.8))); doc.setLineWidth(0.6); doc.roundedRect(pc.x, yy - 10, w, 14, 4, 4, "FD");
          doc.setTextColor(...(clair ? ENCRE : [255, 255, 255])); doc.text(pc.t, pc.x + 9, yy);
        }
      }
      // en-têtes des jours
      const yj = 122 + decCats;
      g.jours.forEach((j, i) => {
        const d = new Date(j + "T12:00"), x = M + lab + i * colW, fds = [0, 6].includes(d.getDay());
        const fete = feteDu(j);
        if (fete) { doc.setFillColor(...pale(th.accent === undefined ? OR : (th.accent.every((v) => v > 240) ? th.haut : th.accent), 0.84)); doc.roundedRect(x + 1, yj - 4, colW - 2, H - BAS - yj + 6, 6, 6, "F"); }
        else if (fds) { doc.setFillColor(246, 247, 251); doc.rect(x + 1, yj, colW - 2, H - BAS - yj + 2, "F"); }
        police("b", 7.5, fete ? th.haut : fds ? ORANGE : GRIS); doc.setCharSpace(1.4);
        const jn = d.toLocaleDateString("fr-CA", { weekday: fete ? "short" : "long" }).replace(".", "").toUpperCase(); doc.text(jn, x + 9, yj + 9); const jw = doc.getTextWidth(jn); doc.setCharSpace(0);
        if (fete) { police("b", 6.4); const ft = couper({ "Lendemain de Noël": "Lendemain", "Veille du jour de l'An": "Veille du 1er", "Lundi de Pâques": "Lundi Pâques", "Fête du Canada": "Canada", "Fête du Travail": "Travail", "Jour du Souvenir": "Souvenir" }[fete] || fete, colW - jw - 34), fw = doc.getTextWidth(ft) + 10; doc.setFillColor(...th.haut); doc.roundedRect(x + colW - 7 - fw, yj + 1.5, fw, 10, 5, 5, "F"); doc.setTextColor(255, 255, 255); doc.text(ft, x + colW - 7 - fw / 2, yj + 8.6, { align: "center" }); }
        police("x", 19, ENCRE); doc.text(String(d.getDate()), x + 9, yj + 26);
        const wd = doc.getTextWidth(String(d.getDate()));
        police("r", 8.5, GRIS); doc.text(d.toLocaleDateString("fr-CA", { month: "short" }).replace(".", ""), x + 12 + wd, yj + 26);
        police("b", 7, GRIS); doc.text(`${enService[i]} en service`, x + colW - 8, yj + 26, { align: "right" });
      });
      return HAUT;
    };
    const pied = () => {
      const n = doc.getNumberOfPages();
      for (let i = 1; i <= n; i++) {
        doc.setPage(i); const y0 = H - 30;
        doc.setDrawColor(...TRAIT); doc.setLineWidth(0.7); doc.line(M, y0 - 12, W - M, y0 - 12);
        doc.setFillColor(...ENCRE); doc.roundedRect(M, y0 - 6.5, 76, 13, 6.5, 6.5, "F");
        police("b", 6.8, [255, 255, 255]); doc.setCharSpace(1.2); doc.text("CONFIDENTIEL", M + 38, y0 + 2.4, { align: "center" }); doc.setCharSpace(0);
        police("r", 8, GRIS); doc.text("Usage interne du poste · ne pas diffuser ni photographier", M + 84, y0 + 2.6);
        police("r", 8, GRIS); const cx = W / 2 + 40; doc.text("Vérifié par", cx, y0 + 2.6);
        doc.setDrawColor(150, 158, 172); doc.setLineWidth(0.6); doc.line(cx + 48, y0 + 4, cx + 170, y0 + 4); doc.text("Date", cx + 180, y0 + 2.6); doc.line(cx + 202, y0 + 4, cx + 262, y0 + 4);
        doc.text(`${new Date().toLocaleDateString("fr-CA", { day: "numeric", month: "short", year: "numeric" })} · ${i}/${n}`, W - M, y0 + 2.6, { align: "right" });
      }
    };
    let y = tete();
    lignes.forEach((l, k) => {
      const hR = hauteurs[k], t = teinte(l.code);
      if (y + hR > H - BAS + 1) { doc.addPage("legal", "landscape"); y = tete(); }
      // étiquette de relève
      doc.setFillColor(...t.fort); doc.roundedRect(M, y, lab - 8, hR, 7, 7, "F");
      opa(0.12); doc.setFillColor(255, 255, 255); doc.circle(M + lab - 14, y + hR - 4, Math.min(34, hR * 0.6), "F"); opa(1);
      picto(l.code, M + 18, y + 19, t.fort);
      police("x", 13, [255, 255, 255]); doc.text(l.ts ? "TS offerts" : l.r.nom, M + 31, y + 23.5, { maxWidth: lab - 44 });
      police("b", 8.5, [255, 255, 255]); opa(0.88);
      doc.text(l.ts ? "Avant jeudi 17 h" : heuresTxtCourt(l.r.heures), M + 12, y + 40, { maxWidth: lab - 26 }); opa(1);
      if (!l.ts && hR > 70) {
        const moy = Math.round((g.jours.reduce((a, j) => a + l.r.cases[j].length, 0) / nJ) * 10) / 10;
        police("r", 7.5, [255, 255, 255]); opa(0.8); doc.text(`${String(moy).replace(".", ",")} agent${moy >= 2 ? "s" : ""} / jour`, M + 12, y + hR - 10); opa(1);
      }
      // carte de la rangée
      doc.setDrawColor(...TRAIT); doc.setLineWidth(0.7); doc.setFillColor(255, 255, 255);
      opa(0.92); doc.roundedRect(M + lab, y, W - 2 * M - lab, hR, 7, 7, "FD"); opa(1);
      g.jours.forEach((j, i) => { if (feteDu(j)) { doc.setFillColor(...pale(th.accent.every((v) => v > 240) ? th.haut : th.accent, 0.92)); doc.rect(M + lab + i * colW + 1, y + 1, colW - 2, hR - 2, "F"); } else if ([0, 6].includes(new Date(j + "T12:00").getDay())) { doc.setFillColor(248, 249, 252); doc.rect(M + lab + i * colW + 1, y + 1, colW - 2, hR - 2, "F"); } });
      for (let i = 1; i < nJ; i++) { doc.setDrawColor(...TRAIT); doc.setLineDashPattern([1.5, 2.5], 0); doc.line(M + lab + i * colW, y + 6, M + lab + i * colW, y + hR - 6); }
      doc.setLineDashPattern([], 0);
      const ph = PUCE * s, ec = ECART * s, pw = colW - 12;
      g.jours.forEach((j, i) => {
        const x = M + lab + i * colW + 6; let yy = y + PAD * s;
        if (l.ts) {
          for (const o of g.ts[j]) {
            doc.setDrawColor(...t.fort); doc.setFillColor(255, 228, 222); doc.setLineWidth(1.5); doc.setLineDashPattern([3.5, 2], 0);
            doc.roundedRect(x, yy, pw, ph + 3, 4, 4, "FD"); doc.setLineDashPattern([], 0);
            police("x", 7.4 * s); const tw = doc.getTextWidth("TS") + 7; doc.setFillColor(...t.fort); doc.roundedRect(x + 4, yy + (ph + 3) / 2 - 5 * s, tw, 10 * s, 2.5, 2.5, "F");
            doc.setTextColor(255, 255, 255); doc.text("TS", x + 4 + tw / 2, yy + (ph + 3) / 2 + 2.6 * s, { align: "center" });
            police("x", 8.4 * s, t.fort); doc.text(heuresTxtCourt(`${o.debut}–${o.fin}`), x + 9 + tw, yy + ph * 0.66 + 1.5);
            const oc = catOk(g, o.cat) ? g.cats[o.cat].coul : null; if (oc) pastille(x + pw - 8 * s, yy + (ph + 3) / 2, 3.6 * s, oc);
            police("x", 8 * s, t.fort); doc.text(`${o.places} pl.`, x + pw - (oc ? 15 * s : 6), yy + ph * 0.66 + 1.5, { align: "right" });
            yy += ph + 3 + ec;
          }
          return;
        }
        const r = l.r, hc = heuresCase(r, r.cases[j]);
        // minimums de la feuille : vert si atteint, rouge s'il manque du monde
        for (const e of (r.req && r.req[j]) || []) {
          const ok = e.n >= e.requis, hp2 = 11 * s;
          doc.setFillColor(...(ok ? [222, 245, 230] : [253, 226, 226])); doc.roundedRect(x, yy, pw, hp2, hp2 / 2, hp2 / 2, "F");
          doc.setFillColor(...(ok ? [34, 150, 84] : [210, 40, 40])); doc.circle(x + 5.5, yy + hp2 / 2, 2.4 * s, "F");
          police("b", 7.2 * s, ok ? [24, 110, 60] : [180, 30, 30]); doc.text(heuresTxtCourt(`${e.debut}–${e.fin}`), x + 11, yy + hp2 * 0.72);
          police("x", 7.6 * s); doc.text(ok ? `${e.n}/${e.requis}` : `${e.n}/${e.requis} · −${e.requis - e.n}`, x + pw - 5, yy + hp2 * 0.72, { align: "right" });
          yy += hp2 + ec * 0.6;
        }
        if (hc) {
          police("b", 7.6 * s); const tx = heuresTxtCourt(hc), tw = doc.getTextWidth(tx) + 12;
          doc.setFillColor(255, 238, 220); doc.roundedRect(x, yy, Math.min(pw, tw), 11.5 * s, 5.5 * s, 5.5 * s, "F");
          doc.setTextColor(...ORANGE); doc.text(tx, x + 6, yy + 8.3 * s); yy += 11.5 * s + ec;
        }
        for (const c of r.cases[j]) {
          const diff = !hc && `${c.debut}–${c.fin}` !== r.heures && c.debut, hp = diff ? ph * 1.55 : ph;
          const cc = catOk(g, c.cat) ? g.cats[c.cat].coul : null;
          const tsA = r.code === "X"; // TS attribués : en plein, bien visibles
          doc.setFillColor(...(tsA ? t.fort : cc ? pale(cc, 0.3) : t.pale)); doc.roundedRect(x, yy, pw, hp, 4, 4, "F");
          if (cc) { doc.setFillColor(...cc); doc.roundedRect(x + pw - 6, yy, 6, hp, 3, 3, "F"); doc.rect(x + pw - 6, yy, 3, hp, "F"); }
          doc.setFillColor(...t.fort); doc.roundedRect(x, yy, 3, hp, 1.5, 1.5, "F");
          const fin = cc ? pw - 11 : pw - 6;
          let xm = x + 8;
          if (tsA) { police("x", 7.4 * s); const tw = doc.getTextWidth("TS") + 7; doc.setFillColor(255, 255, 255); doc.roundedRect(x + 5, yy + ph * 0.5 - 5 * s, tw, 10 * s, 2.5, 2.5, "F"); doc.setTextColor(...t.fort); doc.text("TS", x + 5 + tw / 2, yy + ph * 0.5 + 2.6 * s, { align: "center" }); xm = x + 10 + tw; }
          police("m", 10 * s, tsA ? [255, 255, 255] : ENCRE); doc.text(c.mat, xm, yy + ph * 0.68);
          if (c.nom) { const mw = doc.getTextWidth(c.mat) + (xm - x - 8); police("r", 8.2 * s, tsA ? [255, 236, 232] : GRIS); doc.text(couper(c.nom, fin - mw - 14), x + fin, yy + ph * 0.68, { align: "right" }); }
          if (diff) { police("b", 7.4 * s, tsA ? [255, 230, 200] : ORANGE); doc.text(heuresTxtCourt(`${c.debut}–${c.fin}`), x + 8, yy + ph * 1.36); }
          yy += hp + ec;
        }
      });
      y += hR + GOUT;
    });
    pied();
    const nom = `horaire-poste-${p.debut}.pdf`, fichier = new File([doc.output("blob")], nom, { type: "application/pdf" });
    if (navigator.canShare && navigator.canShare({ files: [fichier] })) { await navigator.share({ files: [fichier], title: "Horaire du poste" }).catch(() => {}); return; }
    const a = document.createElement("a"); a.href = URL.createObjectURL(fichier); a.download = nom; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }
  const heuresQ = (q) => q.debut && q.fin ? `${q.debut}–${q.fin}` : "Heures à confirmer";
  async function chargerPoste(forcer) {
    if (!hp.debut) hp.debut = aujourdhuiISO();
    const de = [hp.debut, aujourdhuiISO()].sort()[0], a = [isoPlus(hp.debut, 13), isoPlus(aujourdhuiISO(), 90)].sort()[1];
    if (!forcer && hp.de && hp.de <= de && hp.a >= a) return rendrePoste();
    const { data, error } = await sb.rpc("horaire_poste_liste", { p_debut: de, p_fin: a });
    if (error) { toast(traduireErreur(error)); return; }
    hp.quarts = data || []; hp.de = de; hp.a = a;
    rendrePoste();
  }
  function majPastilleTs() {
    const n = hp.quarts.filter((q) => q.est_ts && q.statut === "ouvert" && q.jour >= aujourdhuiISO() && !q.moi_inscrit).length;
    $("#hp-pastille").hidden = !n; $("#hp-pastille").textContent = n;
  }
  function rendrePoste() {
    if (!hp.debut) hp.debut = aujourdhuiISO();
    const ts = hr.onglet === "ts";
    $("#hp-onglet-poste").hidden = ts; $("#hp-onglet-ts").hidden = !ts;
    if (ts && hp.tsVue === "poste") { $("#hp-prec").parentElement.hidden = true; return rendreTsPoste(); }
    $("#hp-prec").parentElement.hidden = ts;
    majPastilleTs();
    if (!ts) {
      const fin = isoPlus(hp.debut, 6);
      $("#hp-periode").textContent = `${jourCourt(hp.debut)} – ${jourCourt(fin)}`;
      const jours = Array.from({ length: 7 }, (_, i) => isoPlus(hp.debut, i));
      const parJour = (iso) => hp.quarts.filter((q) => q.jour === iso);
      const rien = jours.every((j) => !parJour(j).length);
      $("#hp-jours").innerHTML = rien ? `<p class="vide">Aucun horaire publié pour cette semaine. Touchez « Publier un horaire de travail » pour ajouter celui du poste.</p>`
        : jours.map((j) => `<section class="panneau hp-jour${j === aujourdhuiISO() ? " auj" : ""}${parJour(j).length ? "" : " vide"}"><h4>${esc(jourLong(j))}</h4>${parJour(j).length ? `<ul>${parJour(j).map((q) => `
          <li class="${q.est_ts ? "hp-ts-ligne" : ""}"><span class="hp-h">${esc(heuresQ(q))}</span><b class="code-${esc(q.code)}">${esc(q.code)}</b>
          <span class="hp-m">${q.est_ts ? (q.statut === "attribue" ? "TS attribué" : `TS offert · ${q.places} place${q.places > 1 ? "s" : ""}`) : esc(q.matricule || "—")}</span></li>`).join("")}</ul>` : `<small>Aucun quart</small>`}</section>`).join("");
      const pubs = [...new Map(hp.quarts.map((q) => [q.horaire, q])).values()];
      $("#hp-publications").innerHTML = pubs.length ? `<h3 class="intertitre">Horaires publiés</h3>` + pubs.map((q) => `<div class="hp-pub"><span><b>${esc(q.titre || "Horaire du poste")}</b><small>Publié le ${esc(new Date(q.publie_le).toLocaleDateString("fr-CA", { day: "numeric", month: "long" }))}${q.publie_par_moi ? " · par vous" : ""}</small></span>${q.publie_par_moi || estAdmin() ? `<button type="button" class="lien rouge" data-hp-retirer="${esc(q.horaire)}">Retirer</button>` : ""}</div>`).join("") : "";
    } else {
      const auj = aujourdhuiISO();
      const offerts = hp.quarts.filter((q) => q.est_ts && q.jour >= auj);
      $("#hp-ts").innerHTML = offerts.length ? offerts.map((q) => {
        const inscrits = (q.inscrits || []).filter((i) => i.statut !== "retire");
        const moi = q.moi_inscrit;
        const etatMoi = moi === "retenu" ? `<span class="hp-etat ok">Vous l'avez obtenu</span>` : moi === "non_retenu" ? `<span class="hp-etat">Non retenu</span>` : moi === "inscrit" ? `<span class="hp-etat inscrit">Inscrit</span>` : "";
        return `<article class="panneau hp-carte"><div class="hp-carte-tete"><b>${esc(jourLong(q.jour))}</b>${etatMoi}</div>
          <p>${esc(heuresQ(q))} · ${esc(q.code)} · ${q.places} place${q.places > 1 ? "s" : ""} · ${inscrits.length} inscrit${inscrits.length > 1 ? "s" : ""}</p>
          ${q.statut === "ouvert" ? (moi === "inscrit" ? `<button type="button" class="btn-secondaire" data-hp-inscrire="${esc(q.id)}" data-v="0">Me désinscrire</button>` : `<button type="button" class="btn-principal" data-hp-inscrire="${esc(q.id)}" data-v="1">M'inscrire${etat.profil && etat.profil.matricule ? ` (matricule ${esc(etat.profil.matricule)})` : ""}</button>`) : `<p class="aide">Attribué.</p>`}
        </article>`;
      }).join("") : `<p class="vide">Aucun temps supplémentaire offert pour l'instant.</p>`;
      const aApprouver = offerts.filter((q) => q.statut === "ouvert" && (q.inscrits || []).some((i) => i.statut === "inscrit"));
      $("#hp-approb").innerHTML = aApprouver.length ? aApprouver.map((q) => {
        const ins = q.inscrits.filter((i) => i.statut === "inscrit");
        return `<article class="panneau hp-carte" data-hp-q="${esc(q.id)}"><div class="hp-carte-tete"><b>${esc(jourLong(q.jour))}</b><span class="hp-etat">${q.places} place${q.places > 1 ? "s" : ""}</span></div>
          <p>${esc(heuresQ(q))} · ${esc(q.code)}</p>
          <ol class="hp-inscrits">${ins.map((i, k) => `<li><label><input type="checkbox" data-hp-u="${esc(i.id)}"${k < q.places ? " checked" : ""}> Matricule <b>${esc(i.matricule || "?")}</b>${i.moi ? " (vous)" : ""}${i.anciennete_connue ? "" : ` <small>ancienneté non inscrite</small>`}</label></li>`).join("")}</ol>
          <p class="aide">Ordre proposé : ancienneté (date d'entrée à la SQ dans Mon compte), puis ordre d'inscription.</p>
          <button type="button" class="btn-principal" data-hp-approuver="${esc(q.id)}">Approuver et aviser</button></article>`;
      }).join("") : `<p class="vide">Aucune inscription à approuver.</p>`;
      const mer = new Date().getDay() === 3;
      $("#hp-mercredi").hidden = !(mer && aApprouver.length);
      $("#hp-mercredi").textContent = `C'est mercredi : ${aApprouver.length} quart${aApprouver.length > 1 ? "s" : ""} de TS à approuver.`;
    }
  }
  $("#hp-prec").addEventListener("click", () => { hp.debut = isoPlus(hp.debut, -7); chargerPoste(); });
  $("#hp-suiv").addEventListener("click", () => { hp.debut = isoPlus(hp.debut, 7); chargerPoste(); });
  $("#hr-poste-vue").addEventListener("click", async (e) => {
    const ins = e.target.closest("[data-hp-inscrire]");
    if (ins) {
      ins.disabled = true;
      const { error } = await sb.rpc("ts_inscrire", { p_quart: ins.dataset.hpInscrire, p_inscrire: ins.dataset.v === "1" });
      if (error) { ins.disabled = false; return toast(traduireErreur(error)); }
      toast(ins.dataset.v === "1" ? "Inscrit. Vous serez avisé si vous obtenez ce TS." : "Désinscrit.");
      return chargerPoste(true);
    }
    const ap = e.target.closest("[data-hp-approuver]");
    if (ap) {
      const carte = ap.closest("[data-hp-q]");
      const ids = $$("[data-hp-u]:checked", carte).map((c) => c.dataset.hpU);
      if (!ids.length) return toast("Cochez au moins un agent.");
      if (!confirm(`Attribuer ce TS à ${ids.length} agent${ids.length > 1 ? "s" : ""} ? ${ids.length > 1 ? "Ils seront avisés" : "L'agent sera avisé"} et le quart s'ajoutera à son horaire.`)) return;
      ap.disabled = true;
      const { error } = await sb.rpc("ts_attribuer", { p_quart: ap.dataset.hpApprouver, p_retenus: ids });
      if (error) { ap.disabled = false; return toast(traduireErreur(error)); }
      toast("TS attribué. Les agents retenus sont avisés.");
      return chargerPoste(true).then(integrerTsRetenus);
    }
    const ret = e.target.closest("[data-hp-retirer]");
    if (ret) {
      if (!confirm("Retirer cet horaire du poste ? Les TS encore ouverts seront annulés.")) return;
      const { error } = await sb.rpc("horaire_poste_retirer", { p_horaire: ret.dataset.hpRetirer });
      if (error) return toast(traduireErreur(error));
      toast("Horaire retiré."); chargerPoste(true);
    }
  });
  // TS obtenus : ajoutés à l'horaire personnel selon la rotation (avant ou après le quart, ou journée de TS)
  async function integrerTsRetenus() {
    if (!(estSQ() || estAdmin()) || !hr.chargé) return;
    const { data, error } = await sb.rpc("mes_ts_retenus");
    if (error || !data || !data.length) return;
    let n = 0;
    for (const t of data) {
      const iso = t.jour;
      const ex = { ...(hr.exceptions[iso] || {}) };
      const q = quartDu(iso, hr);
      const h = heuresJour(q.code, iso, hr);
      const bloc = t.debut && t.fin ? { debut: t.debut, fin: t.fin } : null;
      if (h && bloc && ["J", "S", "N"].includes(q.code)) {
        // Collé à un quart régulier : TS avant ou après le quart
        if (bloc.fin <= h[0] && !(ex.tspAvant && ex.tspAvant.debut)) { ex.tspAvant = bloc; if (!hr.exceptions[iso]) ex.type = q.code; }
        else if (!(ex.tsp && ex.tsp.debut)) { ex.tsp = bloc; if (!hr.exceptions[iso]) ex.type = q.code; }
        else continue;
        ex.note = [ex.note, "TS du poste"].filter(Boolean).join(" · ");
      } else {
        Object.assign(ex, { type: "X", ...(bloc || {}), note: [ex.note, "TS du poste"].filter(Boolean).join(" · ") });
      }
      marquerTsAVenir(iso, ex);
      hr.exceptions[iso] = ex; n++;
      await sb.rpc("ts_integre", { p_quart: t.quart });
    }
    if (n) { await sauverHoraire(); rendreHoraire(); toast(`${n} TS obtenu${n > 1 ? "s" : ""} ajouté${n > 1 ? "s" : ""} à votre horaire.`); }
  }
  // Publication : formulaire, lignes modifiables, lecture d'une photo
  const CODES_PUB = ["J", "S", "N", "X"];
  // Catégories de la feuille (légende colorée en haut de l'horaire) : lues sur la photo, modifiables avant de confirmer
  let pubCats = [], pubEffectifs = [];
  const optionsCat = (sel) => `<option value="">—</option>${pubCats.map((c, i) => `<option value="${i}" ${+sel === i && sel !== "" && sel !== undefined ? "selected" : ""}>${esc(c.nom.length > 30 ? c.nom.slice(0, 29) + "…" : c.nom)}</option>`).join("")}`;
  function rendreCatsPub() {
    const z = $("#pub-cats-liste"); if (!z) return;
    $("#pub-cats").hidden = !pubCats.length && !$("#pub-cats").dataset.ouvert;
    z.innerHTML = pubCats.map((c, i) => `<li><span class="pc-num" style="background:${hexDe(c.coul)}"></span><input type="color" value="${hexDe(c.coul)}" data-pc-coul="${i}" aria-label="Couleur"><input value="${esc(c.nom)}" maxlength="90" data-pc-nom="${i}" aria-label="Nom de la catégorie"><button type="button" class="btn-icone" data-pc-suppr="${i}" aria-label="Retirer cette catégorie">✕</button></li>`).join("");
    for (const sel of $$("#pub-table .pq-cat")) { const v = sel.value; sel.innerHTML = optionsCat(v); peindreLignePub(sel.closest("tr")); }
  }
  function peindreLignePub(tr) { const sel = $(".pq-cat", tr), c = sel && sel.value !== "" ? pubCats[+sel.value] : null; sel.style.background = c ? hexDe(c.coul) : ""; }
  function ligneQuartPub(q = {}) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><input type="date" class="pq-jour" value="${esc(q.jour || "")}" required></td>
      <td><input type="time" class="pq-debut" value="${esc(q.debut || "")}"></td><td><input type="time" class="pq-fin" value="${esc(q.fin || "")}"></td>
      <td><input class="pq-code" maxlength="3" value="${esc(q.code || (q.ts ? "X" : "J"))}" list="pub-codes" autocapitalize="characters"></td>
      <td><input class="pq-mat" maxlength="12" inputmode="numeric" value="${esc(q.matricule || "")}" ${q.ts ? "disabled" : ""}></td>
      <td><input type="checkbox" class="pq-ts" ${q.ts ? "checked" : ""} aria-label="Temps supplémentaire offert"></td>
      <td><input type="number" class="pq-places" min="1" max="20" value="${q.places || 1}" ${q.ts ? "" : "disabled"}></td>
      <td><select class="pq-cat" aria-label="Catégorie">${optionsCat(q.cat === undefined ? "" : q.cat)}</select></td>
      <td><button type="button" class="btn-icone pq-suppr" aria-label="Retirer ce quart">✕</button></td>`;
    if (q.auto) { tr.classList.add("ct-auto-ligne"); tr.dataset.lu = q.matricule || ""; }
    if (q.doute) { tr.classList.add("pq-doute"); tr.dataset.doute = "1"; $(".pq-mat", tr).title = "Lecture incertaine : vérifiez ce matricule"; }
    peindreLignePub(tr);
    return tr;
  }
  function majComptePub() { const n = $$("#pub-table tbody tr").length; $("#pub-compte").textContent = `${n} quart${n > 1 ? "s" : ""}`; }
  let pubBeta = false; // fiche de publication ouverte depuis la bêta « Poste » (mode test)
  function ouvrirPublication() {
    pubBeta = false; $("#pub-titre-h").textContent = "Publier un horaire de travail"; $("#pub-ok").textContent = "Publier au poste";
    $("#pub-photo-conseils").hidden = true;
    pubCats = []; pubEffectifs = []; delete $("#pub-cats").dataset.ouvert; rendreCatsPub();
    const lun = isoPlus(lundiDe(aujourdhuiISO()), 7);
    $("#pub-debut").value = lun; $("#pub-fin").value = isoPlus(lun, 13); $("#pub-titre").value = "";
    $("#pub-table tbody").innerHTML = ""; $("#pub-table tbody").appendChild(ligneQuartPub({ jour: lun })); majComptePub();
    if (!$("#pub-codes")) { const dl = document.createElement("datalist"); dl.id = "pub-codes"; dl.innerHTML = CODES_PUB.map((c) => `<option value="${c}">`).join(""); document.body.appendChild(dl); }
    $("#pub-photo-etat").textContent = "La photo est lue sur cet appareil, puis effacée : elle n'est jamais envoyée ni gardée. Vérifiez et corrigez les quarts lus avant de publier.";
    // Heures par code : celles de ma rotation, si je l'ai configurée
    const hc = (hr.config && hr.config.heures) || {};
    for (const c of ["J", "S", "N"]) if (hc[c]) { $(`[data-ph-deb="${c}"]`).value = hc[c][0]; $(`[data-ph-fin="${c}"]`).value = hc[c][1]; }
    $("#pub-voile").hidden = false;
  }
  $("#hp-publier").addEventListener("click", ouvrirPublication);

  /* ---------------- Bêta « Poste » (administrateur seulement, MODE TEST) ----------------
     Lecture d'un horaire en photo, assignation aux patrouilleurs du poste selon le matricule, puis attribution du TS
     du jeudi 17 h (équité : le moins de TS obtenus ce mois-ci, puis ancienneté). Tout est simulé : rien n'est écrit
     dans l'horaire des collègues et aucune notification ne leur est envoyée. Gardé dans cette session seulement. */
  const hb = { onglet: "horaire", membres: null, plan: null, ts: [], attribution: null };
  try { Object.assign(hb, JSON.parse(sessionStorage.getItem("pm-beta-poste") || "{}"), { membres: null }); } catch { /* facultatif */ }
  const sauverBeta = () => { try { sessionStorage.setItem("pm-beta-poste", JSON.stringify({ onglet: hb.onglet, plan: hb.plan, ts: hb.ts, attribution: hb.attribution })); } catch { /* facultatif */ } };
  const normMat = (m) => String(m || "").trim().toUpperCase().replace(/^0+(?=\d)/, "");
  async function membresBeta() {
    if (hb.membres) return hb.membres;
    const { data, error } = await sb.rpc("beta_membres_poste");
    if (error) { toast(traduireErreur(error)); return []; }
    hb.membres = data || [];
    return hb.membres;
  }
  const nomAgent = (m) => [m.grade, m.nom].filter(Boolean).join(" ") || `Matricule ${m.matricule}`;
  const minQ = (t) => { const [a, b] = String(t).split(":").map(Number); return a * 60 + b; };
  const intervalle = (q) => { if (!q.debut || !q.fin) return null; const d = minQ(q.debut); let f = minQ(q.fin); if (f <= d) f += 1440; return [d, f]; };
  const chevauche = (a, b) => { if (a.jour !== b.jour) return false; const x = intervalle(a), y = intervalle(b); return !x || !y || (x[0] < y[1] && y[0] < x[1]); };
  const heuresTxt = (q) => (q.debut && q.fin ? `${q.debut.replace(":", " h ")} à ${q.fin.replace(":", " h ")}`.replace(/ h 00/g, " h") : "heures à préciser");

  async function betaAssigner(quarts, debut, fin, categories = [], effectifs = []) {
    const membres = await membresBeta();
    const parMat = new Map(membres.filter((m) => m.matricule).map((m) => [normMat(m.matricule), m]));
    const agents = new Map(), inconnus = new Map();
    // matricule mal lu sur la photo (un chiffre de différence, ou un chiffre manquant) : rattaché à l'unique membre proche, à vérifier
    const proche = (lu) => {
      const l = normMat(lu), c = [...parMat.entries()].filter(([k]) => {
        if (k.length === l.length) { let e = 0; for (let i = 0; i < k.length; i++) if (k[i] !== l[i]) e++; return e === 1; }
        if (k.length === l.length + 1) { for (let i = 0; i < k.length; i++) if (k.slice(0, i) + k.slice(i + 1) === l) return true; }
        return false;
      });
      return c.length === 1 ? c[0][1] : null;
    };
    for (const q of quarts.filter((x) => !x.ts && x.matricule)) {
      let m = parMat.get(normMat(q.matricule)), approx = false;
      if (!m && q.auto && (m = proche(q.matricule))) approx = true;
      if (!m) { inconnus.set(q.matricule, (inconnus.get(q.matricule) || 0) + 1); continue; }
      if (!agents.has(m.id)) agents.set(m.id, { id: m.id, nom: nomAgent(m), matricule: m.matricule, rotation: m.rotation, quarts: [] });
      agents.get(m.id).quarts.push({ jour: q.jour, code: q.code, debut: q.debut, fin: q.fin, ...(approx || q.doute ? { lu: q.matricule } : {}), ...(q.cat !== undefined ? { cat: q.cat } : {}) });
    }
    hb.plan = { debut, fin, lu_le: new Date().toISOString(), agents: [...agents.values()].sort((a, b) => a.nom.localeCompare(b.nom)), inconnus: [...inconnus.entries()], quarts: quarts.filter((x) => !x.ts), categories, effectifs };
    hb.ts = quarts.filter((x) => x.ts).map((q, i) => ({ id: `ts${i}-${q.jour}`, jour: q.jour, debut: q.debut, fin: q.fin, code: q.code || "X", places: Math.max(1, +q.places || 1), inscrits: [], ...(q.cat !== undefined ? { cat: q.cat } : {}) }));
    hb.attribution = null; hb.onglet = "horaire"; sauverBeta();
    rendreBeta();
    toast(`${hb.plan.agents.length} agent${hb.plan.agents.length > 1 ? "s" : ""} trouvé${hb.plan.agents.length > 1 ? "s" : ""}${hb.ts.length ? ` · ${hb.ts.length} TS offert${hb.ts.length > 1 ? "s" : ""}` : ""} (test)`);
  }

  // Les inscriptions ouvrent dès que l'horaire est mis (photo lue) et ferment toujours le jeudi suivant à 17 h
  function finInscriptions() {
    const depart = hb.plan && hb.plan.lu_le ? new Date(hb.plan.lu_le) : new Date(), j = new Date(depart);
    j.setHours(17, 0, 0, 0); j.setDate(j.getDate() + ((4 - j.getDay() + 7) % 7));
    if (j <= depart) j.setDate(j.getDate() + 7);
    return j;
  }
  function statutInscriptions() {
    if (!hb.plan) return "Les inscriptions ouvriront dès que l'horaire sera mis.";
    const d = new Date(), fin = finInscriptions(), h = Math.round((fin - d) / 3600000);
    const quand = fin.toLocaleDateString("fr-CA", { weekday: "long", day: "numeric", month: "long" });
    return d < fin ? `Inscriptions ouvertes · fermeture et attribution ${quand} à 17 h (dans ${h < 24 ? `${Math.max(h, 0)} h` : `${Math.round(h / 24)} jour${Math.round(h / 24) > 1 ? "s" : ""}`})` : `Inscriptions fermées depuis ${quand} à 17 h · attribution faite`;
  }

  // Attribution du jeudi 17 h : équité (le moins de TS obtenus ce mois-ci), puis ancienneté, puis premier inscrit.
  function attribuerTS(membres, ecartes = {}) {
    const parId = new Map(membres.map((m) => [m.id, m]));
    const compte = new Map(membres.map((m) => [m.id, +m.ts_mois || 0]));
    const obtenus = new Map(); // TS déjà obtenus dans cette attribution, pour éviter deux TS en même temps
    const res = [];
    for (const q of [...hb.ts].sort((a, b) => (a.jour + (a.debut || "")).localeCompare(b.jour + (b.debut || "")))) {
      const lignes = q.inscrits.map((id, ordre) => {
        const m = parId.get(id) || { id, nom: "?" };
        const regulier = ((hb.plan && hb.plan.agents.find((a) => a.id === id)) || { quarts: [] }).quarts.find((x) => chevauche(x, q));
        const autreTS = (obtenus.get(id) || []).find((x) => chevauche(x, q));
        const ecarte = (ecartes[q.id] || []).includes(id);
        return { id, nom: nomAgent(m), ordre, rang: m.rang, n: compte.get(id) || 0, exclu: ecarte ? "écarté par le sergent" : regulier ? `travaille déjà (${regulier.code} ${heuresTxt(regulier)})` : autreTS ? "a déjà un TS à ces heures" : "" };
      });
      const admissibles = lignes.filter((l) => !l.exclu).sort((a, b) => a.n - b.n || (a.rang ?? 1e9) - (b.rang ?? 1e9) || a.ordre - b.ordre);
      const retenus = admissibles.slice(0, q.places);
      for (const r of retenus) { compte.set(r.id, (compte.get(r.id) || 0) + 1); obtenus.set(r.id, [...(obtenus.get(r.id) || []), q]); }
      const pourquoi = (l) => `${l.n} TS obtenu${l.n > 1 ? "s" : ""} ce mois-ci · ${l.rang ? `ancienneté : ${l.rang}${l.rang === 1 ? "er" : "e"}` : "ancienneté non inscrite"}`;
      res.push({ q, retenus: retenus.map((l) => ({ id: l.id, nom: l.nom, raison: pourquoi(l) })),
        autres: lignes.filter((l) => !retenus.includes(l)).map((l) => ({ id: l.id, nom: l.nom, raison: l.exclu || `${pourquoi(l)} · places déjà comblées` })),
        manque: Math.max(0, q.places - retenus.length) });
    }
    return res;
  }

  async function rendreBeta() {
    $$("[data-hb]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.hb === hb.onglet)));
    $("#hb-horaire").hidden = hb.onglet !== "horaire"; $("#hb-ts").hidden = hb.onglet !== "ts";
    $("#hb-nb-ts").hidden = !hb.ts.length; $("#hb-nb-ts").textContent = hb.ts.length;
    const p = hb.plan;
    $("#hb-resultat").innerHTML = !p ? `<p class="vide">Aucun horaire lu. Touchez « Lire un horaire en photo ».</p>` : `
      ${htmlGrilleHoraire(p)}
      <h3 class="intertitre">Par patrouilleur</h3>
      <p class="aide">${p.agents.length} patrouilleur${p.agents.length > 1 ? "s" : ""} trouvé${p.agents.length > 1 ? "s" : ""} dans votre poste${hb.ts.length ? ` · ${hb.ts.length} TS offert${hb.ts.length > 1 ? "s" : ""} (onglet Temps supplémentaire)` : ""}.</p>
      ${p.inconnus.length ? `<div class="hb-alerte">${p.inconnus.length === 1 ? "Ce matricule lu ne correspond" : `Ces ${p.inconnus.length} matricules lus ne correspondent`} à aucun membre de votre poste : ${p.inconnus.map(([m]) => `<b>${esc(m)}</b>`).join(", ")}. Agent pas encore inscrit dans l'app, matricule absent de son compte, ou chiffre mal lu : vérifiez.</div>` : ""}
      ${p.agents.map((a) => `<article class="panneau hb-agent">
        <div class="hb-agent-tete"><b>${esc(a.nom)}</b><small>Matricule ${esc(a.matricule)}</small></div>
        <ul class="hb-quarts">${a.quarts.sort((x, y) => (x.jour + (x.debut || "")).localeCompare(y.jour + (y.debut || ""))).map((q) => `<li><span>${esc(jourCourt(q.jour))}</span><b class="chip q q-${esc(q.code)}">${esc(q.code)}</b><span>${esc(heuresTxt(q))}</span>${q.lu ? `<small class="hb-lu">lu « ${esc(q.lu)} » : à vérifier</small>` : ""}</li>`).join("")}</ul>
        <p class="hb-action">✓ Serait ajouté à son horaire (${a.quarts.length} quart${a.quarts.length > 1 ? "s" : ""}${a.rotation ? ", ces journées remplacent sa rotation" : ""}).</p>
        <p class="hb-notif">Notification : « Votre horaire du ${esc(jourCourt(p.debut))} au ${esc(jourCourt(p.fin))} est maintenant dans Police Management. »</p>
      </article>`).join("")}`;
    $("#hb-effacer").hidden = !p && !hb.ts.length && !hb.attribution;
    $("#hb-statut").textContent = statutInscriptions();
    const membres = hb.ts.length ? await membresBeta() : [];
    const moi = etat.profil && etat.profil.id, attr = hb.attribution || null, conf = attr && attr.confirme;
    const nomDe = (id) => { const m = membres.find((x) => x.id === id); return m ? nomAgent(m) : id === moi ? "Vous" : "?"; };
    const obtenu = (q, id) => conf && attr.prop.some((x) => x.q.id === q.id && x.retenus.some((l) => l.id === id));
    // Page des agents : chaque TS offert, avec « M'inscrire »
    $("#hb-ts-liste").innerHTML = hb.ts.length ? hb.ts.map((q) => {
      const inscrit = q.inscrits.includes(moi);
      return `<article class="panneau hb-ts" data-hb-q="${esc(q.id)}">
        <div class="hb-agent-tete"><b>${esc(jourLong(q.jour))}</b><small>${esc(heuresTxt(q))} · ${q.places} place${q.places > 1 ? "s" : ""}</small></div>
        <p class="hb-ts-compte">${q.inscrits.length} inscrit${q.inscrits.length > 1 ? "s" : ""}${conf ? (obtenu(q, moi) ? ` · <b class="hb-gagne">vous avez obtenu ce TS</b>` : inscrit ? " · votre inscription n'a pas été retenue" : "") : ""}</p>
        ${conf ? "" : `<button type="button" class="${inscrit ? "btn-secondaire" : "btn-principal"} hb-minscrire" data-hb-moi="${inscrit ? "retirer" : "inscrire"}">${inscrit ? "Me retirer" : "M'inscrire"}</button>`}
        <details class="hb-test"><summary>Inscrits (${q.inscrits.length}) · ajouter des collègues pour le test</summary>
          <div class="hb-inscrits">${q.inscrits.length ? q.inscrits.map((id) => `<span class="hb-chip">${esc(nomDe(id))}${conf ? "" : `<button type="button" data-hb-retirer="${esc(id)}" aria-label="Retirer">✕</button>`}</span>`).join("") : `<small class="aide">Aucun inscrit.</small>`}</div>
          ${conf ? "" : `<select data-hb-inscrire aria-label="Inscrire un agent (test)"><option value="">+ Inscrire un agent (test)</option>${membres.filter((m) => !q.inscrits.includes(m.id)).map((m) => `<option value="${esc(m.id)}">${esc(nomAgent(m))}</option>`).join("")}</select>`}
        </details>
      </article>`; }).join("") : `<p class="vide">Aucun TS offert. Les cases « TS » vides de l'horaire lu apparaissent ici.</p>`;
    // Supervision : réservée aux sergents du poste (et à l'administrateur)
    const sergent = estAdmin() || /sergent/i.test((etat.profil && etat.profil.grade) || "");
    const ferme = hb.plan && new Date() >= finInscriptions();
    $("#hb-attribuer").hidden = !sergent || !!attr || !hb.ts.some((q) => q.inscrits.length);
    $("#hb-attribuer").textContent = ferme ? "Voir la proposition de jeudi 17 h" : "Voir la proposition maintenant (test : sans attendre jeudi 17 h)";
    $("#hb-supervision").hidden = !sergent || !hb.ts.length;
    $("#hb-attribution").innerHTML = !attr ? "" : `<h3 class="intertitre">${conf ? "Attribution confirmée" : "Proposition de l'app"}</h3>
      <p class="aide">${conf ? `Confirmée par ${esc(attr.confirme.par)} le ${esc(new Date(attr.confirme.le).toLocaleString("fr-CA", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }))}. Les agents seraient avisés et le TS ajouté à leur horaire (test : rien n'est envoyé).` : "Règle : le moins de TS obtenus ce mois-ci, puis l'ancienneté. Vérifiez, écartez au besoin un agent (le suivant prend sa place), puis confirmez."}</p>` + attr.prop.map((x) => `<article class="panneau hb-res" data-hb-res="${esc(x.q.id)}">
        <div class="hb-agent-tete"><b>${esc(jourLong(x.q.jour))}</b><small>${esc(heuresTxt(x.q))}</small></div>
        ${x.retenus.map((l) => `<p class="hb-ok">✓ <b>${esc(l.nom)}</b> obtient le TS<small>${esc(l.raison)}</small>${conf ? "" : `<button type="button" class="hb-ecarter" data-hb-ecarter="${esc(l.id)}">Écarter</button>`}</p>`).join("")}
        ${x.autres.map((l) => `<p class="hb-non">✕ ${esc(l.nom)}<small>${esc(l.raison)}</small></p>`).join("")}
        ${x.manque ? `<p class="hb-alerte">${x.manque} place${x.manque > 1 ? "s" : ""} encore libre${x.manque > 1 ? "s" : ""} : personne d'autre d'admissible.</p>` : ""}
        ${conf ? `<p class="hb-notif">Avis : « Vous avez obtenu le TS du ${esc(jourLong(x.q.jour))}. Il est ajouté à votre horaire. » aux retenus, « Votre inscription n'a pas été retenue. » aux autres.</p>` : ""}
      </article>`).join("") + (conf ? `<button type="button" class="btn-secondaire" id="hb-annuler-conf">Annuler la confirmation (test)</button>` : `<button type="button" class="btn-principal" id="hb-confirmer">Confirmer et aviser les agents (test)</button>`);
  }
  $$("[data-hb]").forEach((b) => b.addEventListener("click", () => { hb.onglet = b.dataset.hb; sauverBeta(); rendreBeta(); }));
  $("#hb-photo").addEventListener("click", () => {
    ouvrirPublication(); pubBeta = true;
    $("#pub-titre-h").textContent = "Lire l'horaire du poste (bêta · test)"; $("#pub-ok").textContent = "Assigner aux patrouilleurs (test)";
  });
  $("#hb-ts-liste").addEventListener("change", (e) => {
    const s2 = e.target.closest("[data-hb-inscrire]"); if (!s2 || !s2.value) return;
    const q = hb.ts.find((x) => x.id === s2.closest("[data-hb-q]").dataset.hbQ); if (q && !q.inscrits.includes(s2.value)) q.inscrits.push(s2.value);
    hb.attribution = null; sauverBeta(); rendreBeta();
  });
  $("#hb-ts-liste").addEventListener("click", (e) => {
    const mi = e.target.closest("[data-hb-moi]");
    if (mi) {
      const q = hb.ts.find((x) => x.id === mi.closest("[data-hb-q]").dataset.hbQ), moi = etat.profil && etat.profil.id;
      if (q && moi) q.inscrits = mi.dataset.hbMoi === "inscrire" ? [...q.inscrits.filter((id) => id !== moi), moi] : q.inscrits.filter((id) => id !== moi);
      hb.attribution = null; sauverBeta(); rendreBeta(); return;
    }
    const b = e.target.closest("[data-hb-retirer]"); if (!b) return;
    const q = hb.ts.find((x) => x.id === b.closest("[data-hb-q]").dataset.hbQ); if (q) q.inscrits = q.inscrits.filter((id) => id !== b.dataset.hbRetirer);
    hb.attribution = null; sauverBeta(); rendreBeta();
  });
  // Tout effacer : l'horaire lu, les TS, les inscriptions et l'attribution (deux touchers, pour éviter un effacement par erreur)
  let effacerArme = 0;
  $("#hb-resultat").addEventListener("click", async (e) => {
    const b = e.target.closest("#hp-pdf"); if (!b || !hb.plan) return;
    const t = b.innerHTML; b.disabled = true; b.textContent = "Préparation du PDF…";
    try { await pdfHoraire(hb.plan); } catch (x) { toast("PDF impossible : " + String((x && x.message) || x).replace(/^Error:\s*/, "")); }
    finally { b.disabled = false; b.innerHTML = t; }
  });
  $("#hb-effacer").addEventListener("click", () => {
    const b = $("#hb-effacer");
    if (Date.now() - effacerArme > 4000) { effacerArme = Date.now(); b.textContent = "Touchez encore pour tout effacer"; b.classList.add("hb-effacer-arme"); setTimeout(() => { if (Date.now() - effacerArme >= 4000) { b.textContent = "Tout effacer"; b.classList.remove("hb-effacer-arme"); } }, 4100); return; }
    effacerArme = 0; b.textContent = "Tout effacer"; b.classList.remove("hb-effacer-arme");
    hb.plan = null; hb.ts = []; hb.attribution = null; hb.onglet = "horaire";
    try { sessionStorage.removeItem("pm-beta-poste"); } catch { /* facultatif */ }
    rendreBeta(); toast("Horaire du poste et TS effacés.");
  });
  const proposer = async () => { hb.attribution = { prop: attribuerTS(await membresBeta(), (hb.attribution && hb.attribution.ecartes) || {}), ecartes: (hb.attribution && hb.attribution.ecartes) || {}, confirme: null }; sauverBeta(); await rendreBeta(); };
  $("#hb-attribuer").addEventListener("click", async () => {
    hb.attribution = null; await proposer();
    setTimeout(() => $("#hb-attribution").scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  });
  $("#hb-attribution").addEventListener("click", async (e) => {
    const ec = e.target.closest("[data-hb-ecarter]");
    if (ec && hb.attribution) { const qid = ec.closest("[data-hb-res]").dataset.hbRes; (hb.attribution.ecartes[qid] ||= []).push(ec.dataset.hbEcarter); await proposer(); return; }
    if (e.target.closest("#hb-confirmer") && hb.attribution) {
      const p = etat.profil || {};
      hb.attribution.confirme = { par: [p.grade, p.prenom, p.nom].filter(Boolean).join(" ") || "le sergent", le: new Date().toISOString() };
      sauverBeta(); rendreBeta(); toast("Attribution confirmée (test : aucun avis envoyé).");
    }
    if (e.target.closest("#hb-annuler-conf") && hb.attribution) { hb.attribution.confirme = null; sauverBeta(); rendreBeta(); }
  });
  $("#pub-heures-ok").addEventListener("click", () => {
    let n = 0;
    for (const tr of $$("#pub-table tbody tr")) {
      const c = $(".pq-code", tr).value.trim().toUpperCase();
      const d = $(`[data-ph-deb="${CSS.escape(c)}"]`), f = $(`[data-ph-fin="${CSS.escape(c)}"]`);
      if (!d || !f || !d.value || !f.value || $(".pq-debut", tr).value || $(".pq-fin", tr).value) continue;
      $(".pq-debut", tr).value = d.value; $(".pq-fin", tr).value = f.value; n++;
    }
    toast(n ? `Heures ajoutées à ${n} quart${n > 1 ? "s" : ""}.` : "Aucun quart sans heures pour ces codes.");
  });
  $("#pub-fermer").addEventListener("click", () => ($("#pub-voile").hidden = true));
  $("#pub-cats-ajouter").addEventListener("click", () => { pubCats.push({ nom: "Nouvelle catégorie", coul: [200, 210, 240] }); rendreCatsPub(); const i = $$("#pub-cats-liste [data-pc-nom]"); if (i.length) { i[i.length - 1].focus(); i[i.length - 1].select(); } });
  $("#pub-cats-montrer").addEventListener("click", () => { $("#pub-cats").dataset.ouvert = "1"; $("#pub-cats").hidden = false; if (!pubCats.length) $("#pub-cats-ajouter").click(); });
  $("#pub-cats-liste").addEventListener("input", (e) => {
    const n = e.target.dataset.pcNom, c = e.target.dataset.pcCoul;
    if (n !== undefined) { pubCats[+n].nom = e.target.value; for (const sel of $$("#pub-table .pq-cat")) { const o = sel.querySelector(`option[value="${n}"]`); if (o) o.textContent = e.target.value.length > 30 ? e.target.value.slice(0, 29) + "…" : e.target.value; } }
    if (c !== undefined) { pubCats[+c].coul = rgbDe(e.target.value); e.target.previousElementSibling.style.background = e.target.value; $$("#pub-table tr").forEach((tr) => $(".pq-cat", tr) && peindreLignePub(tr)); }
  });
  $("#pub-cats-liste").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pc-suppr]"); if (!b) return; const i = +b.dataset.pcSuppr;
    for (const sel of $$("#pub-table .pq-cat")) { const v = sel.value; sel.dataset.v = v === "" ? "" : +v === i ? "" : +v > i ? +v - 1 : +v; }
    pubCats.splice(i, 1); rendreCatsPub(); for (const sel of $$("#pub-table .pq-cat")) { sel.value = sel.dataset.v; peindreLignePub(sel.closest("tr")); }
  });
  $("#pub-ajouter").addEventListener("click", () => {
    const rows = $$("#pub-table tbody tr"), der = rows[rows.length - 1];
    $("#pub-table tbody").appendChild(ligneQuartPub({ jour: der ? $(".pq-jour", der).value : $("#pub-debut").value, debut: der ? $(".pq-debut", der).value : "", fin: der ? $(".pq-fin", der).value : "", code: der ? $(".pq-code", der).value : "J" }));
    majComptePub();
  });
  $("#pub-table").addEventListener("click", (e) => { const b = e.target.closest(".pq-suppr"); if (b) { b.closest("tr").remove(); majComptePub(); } });
  $("#pub-table").addEventListener("change", (e) => {
    if (e.target.classList.contains("pq-cat")) return peindreLignePub(e.target.closest("tr"));
    if (!e.target.classList.contains("pq-ts")) return;
    const tr = e.target.closest("tr"), ts = e.target.checked;
    $(".pq-mat", tr).disabled = ts; if (ts) $(".pq-mat", tr).value = "";
    $(".pq-places", tr).disabled = !ts;
    if (ts && ["J", "S", "N", ""].includes($(".pq-code", tr).value)) $(".pq-code", tr).value = "X";
  });
  $("#pub-ok").addEventListener("click", async () => {
    const debut = $("#pub-debut").value, fin = $("#pub-fin").value;
    if (!debut || !fin || fin < debut) return toast("Choisissez la période de l'horaire.");
    const quarts = [];
    for (const tr of $$("#pub-table tbody tr")) {
      const q = { jour: $(".pq-jour", tr).value, debut: $(".pq-debut", tr).value, fin: $(".pq-fin", tr).value, code: $(".pq-code", tr).value.trim().toUpperCase(), matricule: $(".pq-mat", tr).value.trim(), ts: $(".pq-ts", tr).checked, places: +$(".pq-places", tr).value || 1 };
      const cv = $(".pq-cat", tr).value; if (cv !== "" && pubCats[+cv]) q.cat = +cv;
      if (tr.dataset.lu && tr.dataset.lu === q.matricule) { q.auto = true; if (tr.dataset.doute) q.doute = true; } // lu sur la photo, pas retouché
      if (!q.jour) return toast("Chaque quart doit avoir une date.");
      if (q.jour < debut || q.jour > fin) return toast(`Le quart du ${q.jour} est hors de la période.`);
      if (!/^[A-Z]{1,3}$/.test(q.code)) return toast(`Code invalide pour le quart du ${q.jour}.`);
      if (q.matricule && !/^[A-Za-z0-9-]{1,12}$/.test(q.matricule)) return toast(`Matricule invalide pour le quart du ${q.jour}.`);
      if (!q.ts && !q.matricule) return toast(`Le quart du ${q.jour} n'a ni matricule ni TS : ajoutez le matricule de l'agent ou cochez TS.`);
      quarts.push(q);
    }
    if (!quarts.length) return toast("Ajoutez au moins un quart.");
    if (pubBeta) { $("#pub-voile").hidden = true; return betaAssigner(quarts, debut, fin, pubCats.map((c, i) => ({ nom: c.nom.trim() || `Catégorie ${i + 1}`, coul: c.coul })), pubEffectifs.filter((e) => e.jour >= debut && e.jour <= fin)); } // bêta : simulation seulement
    $("#pub-ok").disabled = true;
    const { error } = await sb.rpc("horaire_poste_publier", { p_debut: debut, p_fin: fin, p_titre: $("#pub-titre").value, p_quarts: quarts.map(({ auto, doute, cat, ...q }) => q) });
    $("#pub-ok").disabled = false;
    if (error) return toast(traduireErreur(error));
    $("#pub-voile").hidden = true;
    toast("Horaire publié. Les membres du poste sont avisés.");
    hp.debut = debut; chargerPoste(true);
  });
  // Lecture d'une photo d'horaire : dates, heures, codes, matricules et TS, à vérifier avant de publier
  function analyserHoraire(lignes, debutIso) {
    const rangees = rangeesTexte(lignes);
    const deux = (x) => String(x).padStart(2, "0");
    const dateDe = dateDePeriode(debutIso);
    const JOURS = { lun: 1, mar: 2, mer: 3, jeu: 4, ven: 5, sam: 6, dim: 0 };
    const trouverDates = (t) => {
      const n = normIA(t), res = [];
      let m;
      const re1 = /\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/g; while ((m = re1.exec(n))) { const d = dateDe(+m[3], +m[2], +m[1]); if (d) res.push(d); }
      const re2 = /\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](20\d\d))?\b/g; while ((m = re2.exec(n))) { const d = dateDe(+m[1], +m[2], m[3] ? +m[3] : null); if (d) res.push(d); }
      const re3 = /\b(\d{1,2})(?:er)?\s+(janv|fevr?|mars|avr|mai|juin|juil|aout|sept?|oct|nov|dec)[a-z]*\b/g; while ((m = re3.exec(n))) { const mo = MOIS_FR[m[2]] || MOIS_FR[m[2].slice(0, 3)]; const d = mo && dateDe(+m[1], mo); if (d) res.push(d); }
      if (!res.length) { // « lun 27 » : jour de la semaine et quantième, dans la période
        const re4 = /\b(lun|mar|mer|jeu|ven|sam|dim)[a-z]*\.?\s+(\d{1,2})\b/g;
        while ((m = re4.exec(n))) { for (let k = 0; k < 62; k++) { const iso = isoPlus(debutIso, k - 7); if (+iso.slice(8) === +m[2] && new Date(iso + "T12:00").getDay() === JOURS[m[1]]) { res.push(iso); break; } } }
      }
      return res;
    };
    const quarts = [];
    // Horaire en liste : une ligne par quart (date, heures, code, matricule ou TS)
    let contexte = null;
    for (const r of rangees) {
      const dates = trouverDates(r);
      const plages = [];
      const reH = /\b([01]?\d|2[0-3])\s?[:hH]\s?([0-5]\d)?\s?(?:-|–|—|à|a|au)\s?([01]?\d|2[0-3])\s?[:hH]\s?([0-5]\d)?/g;
      let m; while ((m = reH.exec(r))) plages.push([`${deux(m[1])}:${m[2] || "00"}`, `${deux(m[3])}:${m[4] || "00"}`]);
      if (dates.length === 1 && !plages.length) { contexte = dates[0]; }
      const jour = dates[0] || contexte;
      if (!jour) continue;
      const sansDates = r.replace(/\b20\d\d[-/.]\d{1,2}[-/.]\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}(?:[/.-]20\d\d)?\b/g, " ").replace(reH, " ");
      const code = ((sansDates.match(/\b(JR|NT|[JSNX])\b/) || [])[1] || "").replace("JR", "J").replace("NT", "N");
      const ts = /\b(t\.?\s?s\.?|temps\s+supp|offert|disponible|à combler|a combler|vacant)\b/i.test(r);
      const mats = (sansDates.match(/\b\d{4,6}\b/g) || []).filter((x) => !/^20\d\d$/.test(x));
      if (!plages.length && !code && !ts) continue;
      const [debut, fin] = plages[0] || ["", ""];
      if (ts && !mats.length) quarts.push({ jour, debut, fin, code: "X", ts: true, places: Math.max(1, (r.match(/\?/g) || []).length), auto: true });
      else if (mats.length) mats.forEach((mat) => quarts.push({ jour, debut, fin, code: code || (ts ? "X" : "J"), matricule: mat, ts: false, auto: true }));
      else if (plages.length || code) quarts.push({ jour, debut, fin, code: code || "J", matricule: "", ts: false, auto: true });
    }
    return quarts;
  }
  // Date « jj/mm » sans année : l'année la plus proche de la période publiée
  function dateDePeriode(debutIso) {
    const an0 = +debutIso.slice(0, 4), mois0 = +debutIso.slice(5, 7), deux = (x) => String(x).padStart(2, "0");
    return (j, m, a) => { a = a || (m < mois0 - 6 ? an0 + 1 : m > mois0 + 6 ? an0 - 1 : an0); return dateValide(a, m, j) ? `${a}-${deux(m)}-${deux(j)}` : null; };
  }
  // Grille : rangée d'en-tête avec les jours (jj/mm ou quantièmes consécutifs) et une rangée par matricule ou par TS
  function detecterGrille(mots, debutIso) {
    const dateDe = dateDePeriode(debutIso);
    const ms = mots.filter((m) => m.t && m.t.trim()).map((m) => ({ ...m, t: m.t.trim(), cx: m.x + m.w / 2, cy: m.y + m.h / 2 }));
    const rangs = [];
    for (const m of [...ms].sort((a, b) => a.cy - b.cy)) {
      const r = rangs.find((x) => Math.abs(x.y - m.cy) < Math.max(6, m.h * 0.6));
      if (r) r.m.push(m); else rangs.push({ y: m.cy, h: m.h, m: [m] });
    }
    rangs.forEach((r) => r.m.sort((a, b) => a.cx - b.cx));
    let entete = null, colonnes = null;
    for (const r of rangs) {
      const dates = r.m.map((m) => { const x = normIA(m.t).match(/^(\d{1,2})[/.-](\d{1,2})$/); return x ? { m, iso: dateDe(+x[1], +x[2]) } : null; }).filter((x) => x && x.iso);
      if (dates.length >= 4) { entete = r; colonnes = dates.map((d) => ({ x: d.m.cx, iso: d.iso })); break; }
      const nums = r.m.filter((m) => /^\d{1,2}$/.test(m.t)).map((m) => ({ m, n: +m.t }));
      let suite = [];
      for (const x of nums) { if (!suite.length || x.n === suite[suite.length - 1].n + 1 || (x.n === 1 && suite[suite.length - 1].n >= 28)) suite.push(x); else suite = [x]; if (suite.length >= 5) break; }
      if (suite.length < 5) continue;
      let iso = null; for (let k = -7; k < 40 && !iso; k++) { const c = isoPlus(debutIso, k); if (+c.slice(8) === suite[0].n) iso = c; }
      if (!iso) continue;
      entete = r; colonnes = nums.slice(nums.indexOf(suite[0])).slice(0, 62).map((x, k) => ({ x: x.m.cx, iso: isoPlus(iso, k) }));
      break;
    }
    if (!entete || colonnes.length < 4) return null;
    const pas = (colonnes[colonnes.length - 1].x - colonnes[0].x) / Math.max(1, colonnes.length - 1);
    const rangees = [];
    for (const r of rangs) {
      if (r.y <= entete.y + entete.h * 0.5) continue;
      const etiquette = normIA(r.m.filter((m) => m.cx < colonnes[0].x - pas * 0.5).map((m) => m.t).join(" "));
      const mat = (etiquette.match(/\b(\d{4,6})\b/) || [])[1] || "";
      const ts = /\b(t\.?\s?s\.?|temps\s+supp|offert|a combler|vacant)\b/.test(etiquette);
      if (mat || ts) rangees.push({ y: r.y, h: r.h, mat, ts });
    }
    if (!rangees.length) return null;
    const ecarts = rangees.slice(1).map((r, k) => r.y - rangees[k].y).sort((a, b) => a - b);
    const hauteur = ecarts.length ? ecarts[Math.floor(ecarts.length / 2)] : rangees[0].h * 3;
    return { colonnes, rangees, pas, hauteur };
  }
  /* ---- Horaire de poste en tableau (photo) : lu case par case, sur l'appareil ----
     1. photo redressée, fond coloré retiré (le texte reste noir sur blanc);
     2. traits du tableau repérés : colonnes (jours) et lignes de texte dans chaque colonne;
     3. chaque ligne de texte lue à part (plus fiable qu'une lecture de toute la page);
     4. interprétation : dates en tête, relèves sous les en-têtes d'heures, matricules, TS. */
  function grisNormalise(ctx, w, h, r) {
    const d = ctx.getImageData(0, 0, w, h).data, g = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] + d[i + 1] + d[i + 2]) / 3;
    // fond = maximum local (papier blanc ou case colorée), séparable
    const t = new Uint8Array(w * h), bg = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { const o = y * w; for (let x = 0; x < w; x++) { let m = 0; for (let k = Math.max(0, x - r), e = Math.min(w - 1, x + r); k <= e; k++) if (g[o + k] > m) m = g[o + k]; t[o + x] = m; } }
    for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) { let m = 0; for (let k = Math.max(0, y - r), e = Math.min(h - 1, y + r); k <= e; k++) if (t[k * w + x] > m) m = t[k * w + x]; bg[y * w + x] = m; }
    const n = new Uint8Array(w * h); // 0 = encre, 255 = fond
    for (let j = 0; j < n.length; j++) { const v = g[j] / Math.max(bg[j], 1); n[j] = Math.max(0, Math.min(255, ((v - 0.35) / 0.55) * 255)); }
    return n;
  }
  function angleTableau(n, w, h, vertical) {
    // inclinaison qui aligne le mieux les traits horizontaux (ou verticaux), de -5° à 5°
    const f = 4, W = Math.floor(w / f), H = Math.floor(h / f);
    const pts = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (n[(y * f) * w + x * f] < 140) pts.push(vertical ? y : x, vertical ? x : y);
    const L = vertical ? H : W, M = vertical ? W : H;
    let mieux = 0, score = -1;
    for (let a = -5; a <= 5.001; a += 0.2) {
      const tg = Math.tan((a * Math.PI) / 180), bins = new Float64Array(M * 2 + L * 2);
      for (let i = 0; i < pts.length; i += 2) bins[Math.round(pts[i + 1] - pts[i] * tg) + L] += 1;
      let s = 0; for (const b of bins) s += b * b;
      if (s > score) { score = s; mieux = a; }
    }
    return mieux;
  }
  function decouperTableau(n, w, h) {
    const enc = (j) => n[j] < 150;
    // traits : longues suites d'encre horizontales et verticales
    const LH = Math.max(40, Math.round(w * 0.03)), LV = Math.max(40, Math.round(h * 0.02));
    const trait = new Uint8Array(w * h), colV = new Float64Array(w);
    // trait = encre mince (fond à quelques points de part et d'autre), pas une zone noire; les croisements
    // de traits et une légère inclinaison sont tolérés (petits trous permis)
    const minceH = (x, y) => { const j = y * w + x; return enc(j) && (y < 7 || y >= h - 7 || !enc(j - 7 * w) || !enc(j + 7 * w)); };
    const minceV = (x, y) => { const j = y * w + x; return enc(j) && (x < 7 || x >= w - 7 || !enc(j - 7) || !enc(j + 7)); };
    const suites = (long, larg, test, L, marque) => {
      for (let a = 0; a < larg; a++) {
        let d = -1, trou = 0, pleins = 0;
        for (let b = 0; b <= long; b++) {
          const e = b < long && (test(a, b) || (a > 0 && test(a - 1, b)) || (a + 1 < larg && test(a + 1, b)));
          // un vrai trait est presque continu (une trame grise ou des taches ne le sont pas)
          if (e) { if (d < 0) { d = b; pleins = 0; } trou = 0; pleins++; } else if (d >= 0 && (++trou > 5 || b === long)) { const f = b - trou + 1; if (f - d >= L && pleins >= (f - d) * 0.85) marque(a, d, f); d = -1; trou = 0; }
        }
      }
    };
    suites(w, h, (y, x) => minceH(x, y), LH, (y, d, f) => { for (let k = d; k < f; k++) trait[y * w + k] = 1; });
    // traits horizontaux penchés ou courbés (feuille pas à plat) : suivis pas à pas
    { const vusH = new Uint8Array(w * h);
      for (let x = 0; x < w; x += 3) for (let y = 1; y < h - 1; y++) {
        if (vusH[y * w + x] || trait[y * w + x] || !minceH(x, y)) continue;
        let cy = y, trou = 0, der = x, pleins = 0; const ys = [];
        for (let cx = x; cx < w; cx++) {
          const ok = minceH(cx, cy) ? cy : cy > 1 && minceH(cx, cy - 1) ? cy - 1 : cy < h - 2 && minceH(cx, cy + 1) ? cy + 1 : -1;
          if (ok >= 0) { cy = ok; trou = 0; der = cx; pleins++; for (let k = -2; k <= 2; k++) if (cy + k >= 0 && cy + k < h) vusH[(cy + k) * w + cx] = 1; } else if (++trou > 6) break;
          ys.push(cy);
        }
        // un trait est presque continu; le haut d'un mot écrit ne l'est pas
        if (der - x >= LH && pleins >= (der - x + 1) * 0.9) for (let k = 0; k <= der - x; k++) for (let e = -1; e <= 1; e++) { const yy = ys[k] + e; if (yy >= 0 && yy < h) trait[yy * w + x + k] = 1; }
      } }
    // zone du tableau : le plus grand groupe de traits horizontaux (une autre feuille sur la photo est ignorée)
    const parRang = new Float64Array(h); for (let y = 0; y < h; y++) { let c = 0; for (let x = 0; x < w; x++) c += trait[y * w + x]; parRang[y] = c; }
    const lignesH = []; for (let y = 0; y < h; y++) { let c = 0; for (let k = Math.max(0, y - 6); k <= Math.min(h - 1, y + 6); k++) c += parRang[k]; if (c > w * 0.25) lignesH.push(y); }
    let grp = [], mieux = [];
    for (const y of lignesH) { if (grp.length && y - grp[grp.length - 1] > h * 0.06) grp = []; grp.push(y); if (grp.length && grp[grp.length - 1] - grp[0] > (mieux.length ? mieux[mieux.length - 1] - mieux[0] : -1)) mieux = [...grp]; }
    const ty0 = mieux.length ? mieux[0] : 0, ty1 = mieux.length ? mieux[mieux.length - 1] : h;
    // traits verticaux suivis pas à pas (un trait penché ou courbé reste un seul trait)
    const vus = new Uint8Array(w * h), traits = [];
    for (let y = 0; y < h; y++) for (let x = 1; x < w - 1; x++) {
      if (vus[y * w + x] || !minceV(x, y)) continue;
      let cx = x, trou = 0, der = y, pleins = 0; const xs = [];
      for (let cy = y; cy < h; cy++) {
        let ok = minceV(cx, cy) ? cx : cx > 1 && minceV(cx - 1, cy) ? cx - 1 : cx < w - 2 && minceV(cx + 1, cy) ? cx + 1 : -1;
        if (ok >= 0) { cx = ok; trou = 0; der = cy; pleins++; for (let k = -2; k <= 2; k++) if (cx + k >= 0 && cx + k < w) vus[cy * w + cx + k] = 1; }
        else if (++trou > 6) break;
        xs.push(cx);
      }
      if (der - y >= LV && pleins >= (der - y + 1) * 0.85) { xs.length = der - y + 1; traits.push({ y0: y, y1: der, xs }); for (let k = 0; k < xs.length; k++) for (let e = -1; e <= 1; e++) { const xx = xs[k] + e; if (xx >= 0 && xx < w) trait[(y + k) * w + xx] = 1; } }
    }
    // colonnes, par tranches de hauteur
    const nbT = Math.max(1, Math.min(8, Math.round((ty1 - ty0) / 220))), hT = (ty1 - ty0) / nbT;
    const bandes = [], lignes = [], tranches = [];
    for (let t = 0; t < nbT; t++) {
      const y0 = Math.round(ty0 + t * hT), y1 = Math.round(ty0 + (t + 1) * hT), ym = (y0 + y1) / 2;
      const cand = [];
      for (const tr of traits) {
        const o = Math.min(tr.y1, y1) - Math.max(tr.y0, y0); if (o < (y1 - y0) * 0.2) continue;
        const k = Math.max(0, Math.min(tr.xs.length - 1, Math.round(Math.max(y0, Math.min(ym, tr.y1)) - tr.y0)));
        cand.push({ x: tr.xs[k], o });
      }
      cand.sort((u, v) => u.x - v.x);
      const grp = [];
      for (const c of cand) { const g = grp[grp.length - 1]; if (g && c.x - g.x1 < 25) { g.o += c.o; g.sx += c.x * c.o; g.x1 = c.x; } else grp.push({ o: c.o, sx: c.x * c.o, x1: c.x }); }
      tranches.push({ y0, y1, pics: grp.filter((g) => g.o >= (y1 - y0) * 0.6).map((g) => Math.round(g.sx / g.o)) });
    }
    // une limite de colonne se retrouve d'une tranche à l'autre; un trait isolé (écriture, tache) est ignoré
    const pistes = [];
    tranches.forEach((t, i) => { for (const x of t.pics) { const p = pistes.find((q) => q.der === i - 1 && Math.abs(q.x[i - 1] - x) < 40 && !(i in q.x)); if (p) { p.x[i] = x; p.der = i; } else pistes.push({ x: { [i]: x }, der: i }); } });
    const bonnes = pistes.filter((p) => Object.keys(p.x).length >= Math.max(2, Math.ceil(nbT * 0.4)));
    tranches.forEach((t, i) => {
      const xs = bonnes.map((p) => { if (i in p.x) return p.x[i]; const ks = Object.keys(p.x).map(Number), av = ks.filter((k) => k < i), ap = ks.filter((k) => k > i);
        if (av.length && ap.length) { const a0 = Math.max(...av), a1 = Math.min(...ap); return Math.round(p.x[a0] + ((p.x[a1] - p.x[a0]) * (i - a0)) / (a1 - a0)); }
        return p.x[av.length ? Math.max(...av) : Math.min(...ap)]; }).sort((u, v) => u - v);
      for (let k = 0; k + 1 < xs.length; k++) if (xs[k + 1] - xs[k] > 40) bandes.push([xs[k], xs[k + 1], t.y0, t.y1]);
    });
    // lignes de texte dans chaque case de colonne (une ligne appartient à la tranche qui contient son centre)
    const bruts = [];
    for (const [xa, xb, y0, y1] of bandes) {
      const m = 8, x0 = xa + m, x1 = xb - m, ya = Math.max(0, y0 - 60), yb = Math.min(h, y1 + 60), prof = new Uint16Array(yb - ya + 1);
      for (let y = ya; y < yb; y++) { let c = 0; for (let x = x0; x < x1; x++) { const j = y * w + x; if (enc(j) && !trait[j]) c++; } prof[y - ya] = c; }
      const seuil = Math.max(2, (x1 - x0) * 0.012);
      let d = -1, vide = 0;
      for (let y = ya; y <= yb; y++) {
        const p = y < yb && prof[y - ya] >= seuil;
        if (p) { if (d < 0) d = y; vide = 0; } else if (d >= 0 && (++vide > 2 || y === yb)) {
          const fin = y - vide + 1;
          if (fin - d >= 7 && d > ya && y < yb) bruts.push({ d, fin, xa, xb, x0, x1, y0, y1, prof, ya, seuil });
          d = -1; vide = 0;
        }
      }
    }
    // hauteur habituelle d'une ligne; un bloc plus haut (lignes collées par un pointillé ou un trait penché) est recoupé
    const hs = bruts.map((r) => r.fin - r.d).sort((u, v) => u - v), med = hs[Math.floor(hs.length * 0.4)] || 20;
    const morceaux = [];
    const couper = (r, d, fin) => {
      if (fin - d <= med * 1.7) { morceaux.push({ ...r, d, fin }); return; }
      let mi = -1, mv = Infinity;
      for (let y = Math.round(d + med * 0.7); y < fin - med * 0.7; y++) { const v = r.prof[y - r.ya]; if (v < mv) { mv = v; mi = y; } }
      if (mi < 0) { morceaux.push({ ...r, d, fin }); return; }
      let a2 = mi; while (a2 > d && r.prof[a2 - r.ya] < r.seuil * 2) a2--;
      let b2 = mi; while (b2 < fin && r.prof[b2 - r.ya] < r.seuil * 2) b2++;
      couper(r, d, Math.max(d + 1, a2 + 1)); couper(r, Math.min(fin - 1, b2), fin);
    };
    for (const r of bruts) couper(r, r.d, r.fin);
    for (const r of morceaux) {
      const hh = r.fin - r.d, centre = (r.d + r.fin) / 2;
      if (hh < 7 || hh > med * 3 || centre < r.y0 || centre >= r.y1) continue;
      let gx = r.x1, dx = r.x0; for (let yy = r.d; yy < r.fin; yy++) for (let x = r.x0; x < r.x1; x++) { const j = yy * w + x; if (enc(j) && !trait[j]) { if (x < gx) gx = x; if (x > dx) dx = x; } }
      if (dx - gx >= 6) lignes.push({ x: gx, y: r.d, w: dx - gx + 1, h: hh, xa: r.xa, xb: r.xb });
    }
    return { bandes, lignes, trait };
  }
  // Interprétation des lignes lues : { t, x, y, w, h, xa, xb } (image redressée)
  function interpreterTableauPoste(lus, debutIso, diag = {}) {
    const dateDe = dateDePeriode(debutIso), deux = (x) => String(x).padStart(2, "0");
    const its = lus.filter((l) => l.t && l.t.trim()).map((l) => ({ ...l, n: normIA(l.t).replace(/[|\[\]{}_“”"«»]/g, " ").replace(/\s+/g, " ").trim(), cx: (l.xa + l.xb) / 2, cy: l.y + l.h / 2 }));
    const reD = /(?:^|\s)(\d{1,2})\s?[-–.]?\s?(janv|fevr?|mars|avr|mai|juin|juil|aout|sept?|oct|nov|dec)/;
    let dates = its.map((m) => { const x = m.n.replace(/[^a-z0-9 -]/g, "").match(reD); const iso = x && dateDe(+x[1], MOIS_FR[x[2]] || MOIS_FR[x[2].slice(0, 3)]); return iso ? { m, iso } : null; }).filter(Boolean);
    // noms des jours (DIMANCHE, LUNDI…) : bien lus même quand la date l'est mal
    const DOW = { dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6 };
    let noms = its.map((m) => { const t = m.n.replace(/[^a-z]/g, ""); const k = Object.keys(DOW).find((j) => t === j || (t.length >= 5 && (t.includes(j.slice(0, 5)) || t.includes(j.slice(-5))))); return k ? { m, dow: DOW[k] } : null; }).filter(Boolean);
    // rangée d'en-tête : la plus fournie (dates et noms de jours sont l'un sous l'autre)
    const tete = [...dates.map((d) => d.m), ...noms.map((d) => d.m)];
    if (tete.length < 2) { diag.sansDates = true; return null; }
    let rang = []; for (const m of tete) { const r = tete.filter((e) => Math.abs(e.cy - m.cy) < m.h * 4); if (r.length > rang.length) rang = r; }
    dates = dates.filter((d) => rang.includes(d.m)); noms = noms.filter((d) => rang.includes(d.m));
    const jours = (iso) => Math.round(new Date(iso + "T12:00") / 864e5);
    const dowDe = (iso) => new Date(iso + "T12:00").getDay();
    // largeur d'une journée : celle sur laquelle le plus de paires (dates ou noms de jours) s'accordent
    const paires = [];
    for (let i = 0; i < dates.length; i++) for (let j = i + 1; j < dates.length; j++) { const dj = jours(dates[j].iso) - jours(dates[i].iso); if (dj && Math.abs(dj) < 15) paires.push((dates[j].m.cx - dates[i].m.cx) / dj); }
    for (let i = 0; i < noms.length; i++) for (let j = 0; j < noms.length; j++) { if (noms[j].m.cx <= noms[i].m.cx + 10) continue; const dj = ((noms[j].dow - noms[i].dow + 7) % 7) || 7; paires.push((noms[j].m.cx - noms[i].m.cx) / dj); }
    let pas = 0, voix = 0;
    for (const p of paires) { if (!(p > 20)) continue; const ok = paires.filter((q) => Math.abs(q - p) < p * 0.08); if (ok.length > voix) { voix = ok.length; pas = ok.reduce((u, q) => u + q, 0) / ok.length; } }
    if (!(pas > 20)) { diag.sansDates = true; return null; }
    const x0 = Math.min(...rang.map((m) => m.cx));
    // jour de la semaine de la première colonne, voté par les noms de jours et les dates lues
    const votesDow = new Array(7).fill(0);
    for (const n2 of noms) votesDow[(((n2.dow - Math.round((n2.m.cx - x0) / pas)) % 7) + 7) % 7] += 2;
    for (const d of dates) votesDow[(((dowDe(d.iso) - Math.round((d.m.cx - x0) / pas)) % 7) + 7) % 7] += 1;
    const dow0 = votesDow.indexOf(Math.max(...votesDow));
    // date de la première colonne : celle des dates lues qui s'accordent avec ce jour; sinon, le plus près de la période choisie
    const cand = {};
    for (const d of dates) { const iso0 = isoPlus(d.iso, -Math.round((d.m.cx - x0) / pas)); if (dowDe(iso0) === dow0) cand[iso0] = (cand[iso0] || 0) + 1; }
    let iso0 = Object.keys(cand).sort((u, v) => cand[v] - cand[u])[0];
    if (!iso0) { for (let k = -3; k <= 3 && !iso0; k++) { const c2 = isoPlus(debutIso, k); if (dowDe(c2) === dow0) iso0 = c2; } }
    const base = { iso: iso0, m: { cx: x0 } };
    // colonne = nombre de jours depuis la date de base, selon la position (tolère une colonne coupée en deux)
    for (const m of its) m.k = Math.round((m.cx - base.m.cx) / pas);
    const cols = [...new Set(its.map((m) => m.k))].sort((u, v) => u - v).map((k) => ({ k, iso: null }));
        // à droite : chaque colonne suivante = jour suivant; à gauche : une seule, si on y voit un jour de semaine
    const jourSem = /(lun|mar|mer|jeu|ven|sam|dim)[a-z]*di|\d{1,2}\s?-\s?[a-z]{2,4}$/;
    for (const c of cols) if (c.k >= 0) c.iso = isoPlus(base.iso, c.k);
    for (const c of cols) if (!c.iso && c.k === -1 && its.some((m) => m.k === c.k && jourSem.test(m.n))) c.iso = isoPlus(base.iso, c.k);
    diag.jours = cols.filter((c) => c.iso && its.some((m) => m.k === c.k && /\d{4,5}/.test(m.n))).length;
    // bas de l'en-tête (dates et jours), colonne par colonne : la photo peut pencher
    const basTete = new Map(); for (const m of rang) basTete.set(m.k, Math.max(basTete.get(m.k) || 0, m.y + m.h));
    const basMed = [...basTete.values()].sort((u, v) => u - v)[Math.floor(basTete.size / 2)];
    const sousTete = (m) => m.cy > (basTete.get(m.k) || basMed);
    const hautDates = Math.min(...basTete.values());
    // bas du tableau : la détention (et ce qui suit) n'est pas un quart de patrouille. Une rangée au-dessus de la première
    // étiquette « Détention » n'en fait partie que si son étiquette n'est pas « Minimum » (la première est parfois illisible)
    const det = its.filter((m) => m.cy > hautDates && /^\W{0,2}(d.?t.?n|.?etent|.?tention)/.test(m.n)).sort((u, v) => u.cy - v.cy)[0];
    let fin = Math.min(...its.filter((m) => m.cy > hautDates && /^\W{0,2}(imprim|confidential|volontaires)/.test(m.n)).map((m) => m.y), Infinity);
    let pe = 25, etiq = [];
    if (det) {
      etiq = its.filter((m) => m.k < 0 && m.cy > hautDates);
      // hauteur d'une rangée : écart habituel entre deux matricules d'une même colonne
      const ec = [];
      for (const k of new Set(its.filter((m) => m.k >= 0).map((m) => m.k))) { const ys = its.filter((m) => m.k === k && /\d{4,5}/.test(m.n)).map((m) => m.cy).sort((u, v) => u - v); for (let i = 1; i < ys.length; i++) ec.push(ys[i] - ys[i - 1]); }
      ec.sort((u, v) => u - v); pe = ec[Math.floor(ec.length * 0.3)] || 25;
    }
    const estMinimum = (m) => etiq.some((e) => Math.abs(e.cy - m.cy) < pe * 0.6 && /minim|nimum|inimu|imum/.test(e.n.replace(/[^a-z]/g, "")));
    const horsTableau = (m) => m.cy >= fin || (det && m.cy > det.cy - pe * 3.2 && !estMinimum(m));
    const corps = its.filter((m) => sousTete(m) && !horsTableau(m));
    const colDe = (m) => cols.find((c) => c.k === m.k && c.iso);
    // catégories de la feuille : cases colorées au-dessus des dates (légende), une case de plusieurs lignes = une catégorie
    const hautRang = Math.min(...rang.map((m) => m.y));
    const leg = its.filter((m) => m.fond && m.cy < hautRang - m.h * 0.3 && (m.n.match(/[a-z]/g) || []).length >= 2);
    // la photo est découpée par colonnes : les morceaux voisins de même couleur (à côté ou dessous) forment une seule case
    const chef = leg.map((_, i) => i), trouver = (i) => (chef[i] === i ? i : (chef[i] = trouver(chef[i])));
    for (let i = 0; i < leg.length; i++) for (let j = i + 1; j < leg.length; j++) {
      const u = leg[i], v = leg[j], hm = Math.max(u.h, v.h);
      const dc = distCoul(u.fond, v.fond); if (dc > 42) continue;
      const [h1, h2] = u.y < v.y ? [u, v] : [v, u];
      const cote = Math.abs(u.cy - v.cy) < hm * 1.1 && Math.max(u.xa, v.xa) - Math.min(u.xb, v.xb) < hm * 2.5;
      const dessous = dc < 32 && Math.min(u.xb, v.xb) - Math.max(u.xa, v.xa) > -hm && h2.y - (h1.y + h1.h) < hm * 1.3;
      if (cote || dessous) chef[trouver(i)] = trouver(j);
    }
    const groupes = new Map(); leg.forEach((m, i) => { const k = trouver(i); if (!groupes.has(k)) groupes.set(k, []); groupes.get(k).push(m); });
    const propre = (t) => t.replace(/[|_{}\[\]~°«»“”"]/g, " ").replace(/\s+/g, " ").trim().replace(/^(?:[^\sàÀ0-9*#(] )+/, "").replace(/(?: [^\s0-9*)])+$/, "");
    const categories = [...groupes.values()].map((ms) => {
      // texte dans l'ordre de lecture : rangées de haut en bas, puis de gauche à droite
      const tri = ms.slice().sort((u, v) => (Math.abs(u.cy - v.cy) < Math.max(u.h, v.h) * 0.7 ? u.xa - v.xa : u.cy - v.cy));
      const coul = [0, 1, 2].map((i) => Math.round(ms.reduce((t, m) => t + m.fond[i], 0) / ms.length));
      return { nom: propre(tri.map((m) => propre(m.t)).join(" ")).slice(0, 90), coul, x: Math.min(...ms.map((m) => m.xa)), y: Math.min(...ms.map((m) => m.y)) };
    }).filter((c) => (c.nom.match(/[A-Za-zÀ-ÿ]/g) || []).length >= 2)
      .sort((u, v) => (Math.abs(u.y - v.y) < 40 ? u.x - v.x : u.y - v.y)).slice(0, 12).map(({ nom, coul }) => ({ nom, coul }));
    const catDe = (m) => { if (!m.fond || !categories.length) return undefined; let b = -1, d = 30; categories.forEach((c, i) => { const e = ecartTeinte(c.coul, m.fond); if (e < d) { d = e; b = i; } }); return b >= 0 ? b : undefined; };
    // heures : minutes 00 ou 30 seulement (un « 3 » mal lu donne souvent « 2 »)
    const heureDe = (h, m) => `${deux(+h % 24)}:${!m || m === "00" ? "00" : m === "30" || /^[235]/.test(m) ? "30" : "00"}`;
    const reEnt = /(\d{1,2})\s?[hn]\s?(\d{2})?\s?h?\s?(?:a|-|–)\s?(\d{1,2})\s?[hn]\s?(\d{2})?/;
    const lireEntete = (m) => { const x = m.n.match(reEnt); return x && +x[1] < 25 && +x[3] < 25 ? [heureDe(x[1], x[2]), heureDe(x[3], x[4])] : null; };
    const reMat = /(?:^|[^0-9:])(\d{4,5})(?![0-9:h])/;
    const rePlageTS = /(\d{1,2})\s?[:.h]\s?(\d{2})?\s?h?\s?[-–~]\s?(\d{1,2})\s?[:.h]?\s?(\d{2})?\s?h/;
    const estTS = (m) => /^\W{0,2}t\s?s\b|^\W{0,2}ts/.test(m.n) || /\d{1,2}[:.]\d{2}\s?-|\d\s?-\s?\d{1,2}\s?[hn]\b/.test(m.n);
    const entetes = corps.filter((m) => !estTS(m) && !/:/.test(m.n) && lireEntete(m) && /=|\ba\b/.test(m.n) && colDe(m));
    const cases = corps.filter((m) => colDe(m) && !entetes.includes(m) && (estTS(m) || reMat.test(m.n)));
    // heures lues plusieurs fois (même plage dans d'autres colonnes) = fiables; une lecture isolée et proche est corrigée
    const fiabiliser = (paires) => {
      const f = {}; for (const p of paires) if (p) f[p.join("-")] = (f[p.join("-")] || 0) + 1;
      const surs = Object.keys(f).filter((k) => f[k] >= 2).sort((u, v) => f[v] - f[u]);
      const ecart = (u, v) => { let e = 0; for (let i = 0; i < u.length; i++) if (u[i] !== v[i]) e++; return e; };
      // une lecture (même répétée) qui diffère d'un seul chiffre d'une lecture plus fréquente est corrigée
      return (p) => { if (!p) return p; const k = p.join("-"); const plus = surs.find((s2) => f[s2] > (f[k] || 0) * 1.4 && ecart(s2, k) <= (surs.includes(k) ? 1 : 2)); return plus ? plus.split("-") : p; };
    };
    const rangs = [];
    for (const m of [...entetes].sort((u, v) => u.cy - v.cy)) { const r = rangs.find((x) => Math.abs(x.y - m.cy) < m.h * 1.2); if (r) r.m.push(m); else rangs.push({ y: m.cy, h: m.h, m: [m] }); }
    const blocs = [];
    // deux rangées d'en-têtes collées (ex. 00h à 04h puis 04h à 07h) forment toujours un seul bloc
    for (const r of rangs) { const der = blocs[blocs.length - 1]; if (der && (r.y - der.y1 < r.h * 2.2 || !cases.some((c) => c.cy > der.y1 && c.cy < r.y))) { der.r.push(r); der.y1 = r.y; } else blocs.push({ r: [r], y0: r.y, y1: r.y }); }
    if (!blocs.length) return null;
    // écart habituel entre deux rangées (pour repérer la fin du dernier bloc, avant la détention)
    const ecarts = [];
    for (const c of cols) { const ys = cases.filter((m) => colDe(m) === c).map((m) => m.cy).sort((u, v) => u - v); for (let i = 1; i < ys.length; i++) ecarts.push(ys[i] - ys[i - 1]); }
    ecarts.sort((u, v) => u - v); const pasRang = ecarts[Math.floor(ecarts.length * 0.3)] || 20;
    const plagesTS = cases.filter(estTS).map((m) => { const x = m.n.match(rePlageTS); return x && +x[1] < 25 && +x[3] < 25 ? [heureDe(x[1], x[2]), heureDe(x[3], x[4])] : null; });
    const fiableTS = fiabiliser(plagesTS);
    const quarts = [];
    // heures de chaque bloc, par colonne
    const heures = blocs.map((b) => {
      const parCol = new Map();
      for (const c of cols.filter((c) => c.iso)) {
        const es = b.r.map((r) => r.m.find((m) => colDe(m) === c)).filter(Boolean).map(lireEntete);
        if (es.length) parCol.set(c, [es[0][0], es[es.length - 1][1]]);
      }
      const nbLus = (c) => b.r.filter((r) => r.m.some((m) => colDe(m) === c)).length;
      const fiable = fiabiliser([...parCol.values()]);
      // colonnes dont tous les en-têtes du bloc sont lus : elles donnent les heures habituelles
      const complets = [...parCol.entries()].filter(([c]) => nbLus(c) === b.r.length);
      const freq = {}; for (const [, v] of complets.length ? complets : [...parCol.entries()]) { const k = fiable(v).join("-"); freq[k] = (freq[k] || 0) + 1; }
      const commun = (Object.keys(freq).sort((u, z) => freq[z] - freq[u])[0] || "-").split("-");
      const res = new Map();
      for (const c of cols.filter((c) => c.iso)) {
        // en-tête incomplet (une des lignes d'heures illisible) : heures habituelles du bloc
        const premier = b.r[0].m.find((m) => colDe(m) === c), dernierE = b.r[b.r.length - 1].m.find((m) => colDe(m) === c);
        res.set(c, { hd: premier ? fiable(parCol.get(c))[0] : commun[0], hf: dernierE && (b.r.length > 1 || premier) ? fiable(parCol.get(c))[1] : commun[1], finLue: !!dernierE && b.r.length > 1 });
      }
      return res;
    });
    // les relèves se suivent : la fin d'un bloc est le début du suivant (le dernier finit au début du premier)
    const ecartH = (u, v) => { let e = 0; for (let i = 0; i < Math.max(u.length, v.length); i++) if (u[i] !== v[i]) e++; return e; };
    heures.forEach((hs, i) => { const suiv = heures[(i + 1) % heures.length]; if (heures.length < 2) return;
      for (const [c, v] of hs) { const s2 = suiv.get(c); if (s2 && s2.hd && v.hf !== s2.hd && ecartH(v.hf || "", s2.hd) <= (v.finLue ? 1 : 3)) v.hf = s2.hd; } });
    // effectifs requis écrits sur la feuille (ex. « 07h à 10h = 4 ») : minimum de policiers par plage, chaque jour
    const effectifs = [];
    blocs.forEach((b, i) => {
      for (const r of b.r) for (const m of r.m) {
        const c = colDe(m), e = lireEntete(m), n = m.n.match(/=\s*(\d{1,2})\b/);
        if (!c || !e || !n || +n[1] < 1 || +n[1] > 40) continue;
        const { hd } = heures[i].get(c) || {}, hh = +String(hd || e[0]).slice(0, 2);
        effectifs.push({ jour: c.iso, debut: e[0], fin: e[1], n: +n[1], code: hh >= 22 || hh < 5 ? "N" : hh >= 12 ? "S" : "J" });
      }
    });
    blocs.forEach((b, i) => {
      const dernier = i + 1 === blocs.length, haut = b.y1 + 2, bas = dernier ? fin : blocs[i + 1].y0 - 2;
      for (const c of cols.filter((c) => c.iso)) {
        const { hd, hf } = heures[i].get(c);
        const hh = +String(hd).slice(0, 2), code = !hd ? "J" : hh >= 22 || hh < 5 ? "N" : hh >= 12 ? "S" : "J";
        const offerts = new Map();
        let prec = haut;
        for (const m of cases.filter((m) => colDe(m) === c && m.cy > haut && m.cy < bas).sort((u, z) => u.cy - z.cy)) {
          if (dernier && m.cy - prec > pasRang * 3.2) break; // rangées vides puis détention : fin du tableau
          prec = m.cy;
          const x = m.n.match(rePlageTS), debut1 = m.n.match(/^\W{0,2}t\s?s\s+(\d{1,2})\s?h(\d{2})?\b/);
          const [d, f] = x && +x[1] < 25 && +x[3] < 25 ? (estTS(m) ? fiableTS([heureDe(x[1], x[2]), heureDe(x[3], x[4])]) : [heureDe(x[1], x[2]), heureDe(x[3], x[4])]) : debut1 ? [heureDe(debut1[1], debut1[2]), hf] : [hd, hf];
          const sansHeures = m.n.replace(/(\d{1,2})\s?[:.h]\s?(\d{2})?\s?h?/g, " ");
          let mat = (sansHeures.match(reMat) || [])[1];
          // un nombre de 4 chiffres n'est un matricule que seul dans sa case (sinon c'est souvent un morceau d'heure)
          if (mat && (/^0+$/.test(mat) || (mat.length === 4 && ((m.n.match(/\d/g) || []).length > 4 || /[:\-–]/.test(m.n))))) mat = undefined;
          if (estTS(m) && !mat) { const k = d + "-" + f; offerts.set(k, { jour: c.iso, debut: d, fin: f, code: "X", ts: true, places: ((offerts.get(k) || {}).places || 0) + 1, auto: true, ...(catDe(m) !== undefined ? { cat: catDe(m) } : {}) }); continue; }
          if (!mat) continue;
          quarts.push({ jour: c.iso, debut: d, fin: f, code: estTS(m) ? "X" : code, matricule: mat, ts: false, auto: true, ...(m.doute ? { doute: true } : {}), ...(catDe(m) !== undefined ? { cat: catDe(m) } : {}) });
        }
        quarts.push(...offerts.values());
      }
    });
    if (!quarts.length) return null;
    quarts.categories = categories; diag.categories = categories.length;
    quarts.effectifs = effectifs.filter((e, i) => effectifs.findIndex((x) => x.jour === e.jour && x.debut === e.debut && x.fin === e.fin) === i);
    return quarts;
  }
  // Couleur de fond de chaque ligne lue : médiane des points clairs autour du texte, corrigée selon le blanc du papier
  // (une photo est souvent jaunâtre ou bleutée). Sans couleur nette (blanc, gris) : aucune.
  function couleursLignes(ctx, W, H, lus) {
    const bruts = [];
    for (const l of lus) {
      const p = Math.round(l.h * 0.5), x = Math.max(0, l.x - p), y = Math.max(0, l.y - Math.round(l.h * 0.15));
      const w = Math.min(W - x, l.w + 2 * p), h = Math.min(H - y, Math.round(l.h * 1.3));
      if (w < 3 || h < 3) continue;
      const d = ctx.getImageData(x, y, w, h).data, px = [];
      for (let o = 0; o < d.length; o += 12) px.push([d[o], d[o + 1], d[o + 2], d[o] + d[o + 1] + d[o + 2]]);
      px.sort((u, v) => u[3] - v[3]);
      const fond = px.slice(Math.floor(px.length * 0.45), Math.floor(px.length * 0.92));
      if (!fond.length) continue;
      l.fondBrut = [0, 1, 2].map((i) => { const v = fond.map((q) => q[i]).sort((u, z) => u - z); return v[v.length >> 1]; });
      bruts.push(l.fondBrut);
    }
    const neutres = bruts.filter((f) => Math.max(...f) - Math.min(...f) < 30).sort((u, v) => v[0] + v[1] + v[2] - (u[0] + u[1] + u[2]));
    const ref = neutres.slice(0, Math.max(1, Math.ceil(neutres.length * 0.3)));
    const blanc = ref.length ? [0, 1, 2].map((i) => ref.reduce((t, f) => t + f[i], 0) / ref.length) : [255, 255, 255];
    for (const l of lus) {
      if (!l.fondBrut) continue;
      const c = l.fondBrut.map((v, i) => Math.min(255, Math.round((v * 255) / Math.max(60, blanc[i])))), mx = Math.max(...c), mn = Math.min(...c);
      // couleur nette, ou pâle mais plus foncée que le papier (ex. lavande pâle)
      const sat = (mx - mn) / Math.max(1, mx);
      l.fond = mx > 40 && (sat > 0.1 || (sat > 0.05 && mx < 236)) ? c : null; delete l.fondBrut;
    }
  }
  const distCoul = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // ressemblance de deux couleurs de cases : surtout la teinte (direction de la couleur), un peu l'intensité et la clarté
  // (une case peut être dans l'ombre ou plus pâle que sa légende). Plus petit = plus semblable.
  const ecartTeinte = (a, b) => {
    const ma = (a[0] + a[1] + a[2]) / 3, mb = (b[0] + b[1] + b[2]) / 3, ca = a.map((v) => v - ma), cb = b.map((v) => v - mb);
    const na = Math.hypot(...ca), nb = Math.hypot(...cb); if (na < 4 || nb < 4) return 999;
    const cos = (ca[0] * cb[0] + ca[1] * cb[1] + ca[2] * cb[2]) / (na * nb);
    return (1 - cos) * 300 + Math.abs(ma - mb) * 0.1 + Math.abs(na - nb) * 0.2;
  };
  async function lireTableauPoste(canvas, debutIso, w, progres, erreur, diag = {}) {
    // taille de travail : le petit côté vers 2400 px (texte assez gros), au plus 9 millions de points
    let k = Math.min(3, 2400 / Math.min(canvas.width, canvas.height));
    k = Math.min(k, Math.sqrt(9e6 / (canvas.width * canvas.height)));
    let W = Math.round(canvas.width * k), H = Math.round(canvas.height * k);
    let c = document.createElement("canvas"); c.width = W; c.height = H;
    let ctx = c.getContext("2d", { willReadFrequently: true }); ctx.imageSmoothingQuality = "high"; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.drawImage(canvas, 0, 0, W, H);
    const r = Math.max(5, Math.round(W / 300));
    if (progres) progres("Repérage du tableau…");
    let n = grisNormalise(ctx, W, H, r);
    // redresse la photo : les lignes du tableau deviennent horizontales et les colonnes verticales
    // (deux cisaillements indépendants : une photo prise un peu de côté penche différemment dans les deux sens)
    const tA = Math.tan((angleTableau(n, W, H) * Math.PI) / 180), tB = Math.tan((angleTableau(n, W, H, true) * Math.PI) / 180);
    if (Math.abs(tA) > 0.003 || Math.abs(tB) > 0.003) {
      const W2 = Math.round(W + Math.abs(tB) * H), H2 = Math.round(H + Math.abs(tA) * W);
      const c2 = document.createElement("canvas"); c2.width = W2; c2.height = H2;
      const x2 = c2.getContext("2d", { willReadFrequently: true }); x2.fillStyle = "#fff"; x2.fillRect(0, 0, W2, H2);
      x2.setTransform(1, -tA, -tB, 1, tB > 0 ? tB * H : 0, tA > 0 ? tA * W : 0); x2.drawImage(c, 0, 0); x2.setTransform(1, 0, 0, 1, 0, 0);
      c.width = 0; c = c2; ctx = x2; W = W2; H = H2; n = grisNormalise(ctx, W, H, r);
    }
    const { lignes, trait } = decouperTableau(n, W, H);
    // qualité de la photo : taille du texte, netteté, lumière, angle (pour dire quoi corriger)
    {
      const hs = lignes.map((l) => l.h).sort((u, v) => u - v);
      diag.texte = hs.length ? hs[Math.floor(hs.length / 2)] / k : 0; // hauteur des chiffres, en points de la photo
      const nets = [];
      for (const l of lignes.slice(0, 400)) {
        let gmax = [], lo = 255, hi = 0;
        for (let y = l.y; y < l.y + l.h; y++) for (let x = l.x; x < l.x + l.w - 1; x++) { const j = y * W + x, v = n[j]; if (v < lo) lo = v; if (v > hi) hi = v; gmax.push(Math.abs(n[j + 1] - v)); }
        if (hi - lo < 60 || !gmax.length) continue;
        gmax.sort((u, v) => u - v); nets.push(gmax[Math.floor(gmax.length * 0.97)] / (hi - lo));
      }
      nets.sort((u, v) => u - v); diag.nettete = nets.length ? nets[Math.floor(nets.length / 2)] : 0;
      diag.angle = Math.max(Math.abs(Math.atan(tA)), Math.abs(Math.atan(tB))) * 180 / Math.PI;
      const vig = document.createElement("canvas"); vig.width = 120; vig.height = Math.max(1, Math.round((120 * H) / W));
      const vctx = vig.getContext("2d", { willReadFrequently: true }); vctx.drawImage(c, 0, 0, vig.width, vig.height);
      const vd = vctx.getImageData(0, 0, vig.width, vig.height).data, gr = [];
      for (let o = 0; o < vd.length; o += 4) gr.push((vd[o] + vd[o + 1] + vd[o + 2]) / 3);
      gr.sort((u, v) => u - v); diag.lumiere = gr[Math.floor(gr.length * 0.9)]; vig.width = 0;
      diag.lignes = lignes.length;
    }
    if (lignes.length < 10) { c.width = 0; return null; }
    n = null;
    await w.setParameters({ tessedit_pageseg_mode: "7", tessedit_char_whitelist: "" });
    // chaque ligne est découpée dans la photo redressée, agrandie, puis le fond coloré est retiré
    const piece = document.createElement("canvas"), pctx = piece.getContext("2d", { willReadFrequently: true });
    const lecteur = { nom: pontNatifRegistre ? "vision" : "tesseract" };
    // moteur de lecture : Vision d'Apple dans l'app iPhone (le plus fiable), sinon Tesseract
    let natif = !!(pontNatifRegistre && etat.profil && etat.profil.id), essaiNatif = true;
    const viaNatif = async () => {
      const r = await Promise.race([appelRegistre("lireTexte", { image: piece.toDataURL("image/jpeg", 0.95).split(",")[1] }), erreur]);
      return (Array.isArray(r) ? r : []).slice().sort((u, v) => (u.x || 0) - (v.x || 0)).map((x) => x.t || "").join(" ").replace(/\s+/g, " ").trim();
    };
    const lireMoteur = async () => {
      if (natif) {
        try { const t = await viaNatif(); essaiNatif = false; return t; }
        catch (e) {
          // la lecture d'Apple passe par le coffre de l'app : s'il est fermé, Face ID l'ouvre une fois, puis on réessaie
          if (essaiNatif) {
            essaiNatif = false;
            try { if (progres) progres("Face ID : ouverture du lecteur d'Apple…"); await appelRegistre("deverrouiller"); const t = await viaNatif(); lecteur.nom = "vision"; return t; } catch { /* refusé ou non offert */ }
          }
          natif = false; lecteur.nom = "tesseract";
        }
      }
      const { data } = await Promise.race([w.recognize(piece), erreur]);
      return (data.text || "").replace(/\s+/g, " ").trim();
    };
    const lirePiece = async (l, hauteur, noir, otsu, flou, dur, brut) => {
      // seulement les rangées de la ligne de texte (les traits au-dessus et au-dessous restent dehors), marges blanches
      const z = Math.max(1, Math.min(4, hauteur / l.h)), padX = Math.round(l.h * 0.4);
      const sx = Math.max(0, l.x - padX), sy = Math.max(0, l.y - 1), sw = Math.min(W - sx, l.w + padX * 2), sh = Math.min(H - sy, l.h + 2);
      const pw = Math.round(sw * z), ph = Math.round(sh * z), M = Math.round(12 + l.h * z * 0.3);
      piece.width = pw + M * 2; piece.height = ph + M * 2;
      pctx.fillStyle = "#fff"; pctx.fillRect(0, 0, piece.width, piece.height);
      pctx.imageSmoothingQuality = "high"; pctx.drawImage(c, sx, sy, sw, sh, M, M, pw, ph);
      if (natif) return lireMoteur(); // Vision lit mieux la photo telle quelle (couleurs comprises)
      if (brut) { // photo telle quelle, lue comme une ligne brute (chiffres gras ou flous)
        await w.setParameters({ tessedit_pageseg_mode: "13" });
        try { return await lireMoteur(); } finally { await w.setParameters({ tessedit_pageseg_mode: "7" }); }
      }
      const im = pctx.getImageData(0, 0, piece.width, piece.height), d = im.data;
      if (flou) { // trame grise (photocopie) : un léger flou efface les points, pas les chiffres
        const W2 = piece.width, H2 = piece.height, g0 = new Float32Array(W2 * H2), r2 = Math.max(1, Math.round(hauteur / 16));
        for (let j = 0; j < g0.length; j++) g0[j] = (d[j * 4] + d[j * 4 + 1] + d[j * 4 + 2]) / 3;
        for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) { let t = 0, n2 = 0; for (let yy = Math.max(0, y - r2); yy <= Math.min(H2 - 1, y + r2); yy++) for (let xx = Math.max(0, x - r2); xx <= Math.min(W2 - 1, x + r2); xx++) { t += g0[yy * W2 + xx]; n2++; } const o = (y * W2 + x) * 4; d[o] = d[o + 1] = d[o + 2] = t / n2; }
      }
      // fond = gris clair de la case (papier ou couleur); l'encre, nettement plus foncée, devient noire
      const gs = []; for (let y = M; y < M + ph; y += 2) for (let x = M; x < M + pw; x += 2) { const o = (y * piece.width + x) * 4, g1 = (d[o] + d[o + 1] + d[o + 2]) / 3; if (g1 < 253) gs.push(g1); }
      gs.sort((u, v) => u - v); const fond = Math.max(gs[Math.floor(gs.length * 0.85)] || 255, 1);
      if (otsu) { // seuil automatique (texte sur fond foncé)
        const hist = new Array(256).fill(0); for (const g of gs) hist[Math.round(g)]++;
        let tot = gs.length, sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
        let sB = 0, wB = 0, best = 0, seuil = 128;
        for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = tot - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; seuil = i; } }
        for (let o = 0; o < d.length; o += 4) { const g = (d[o] + d[o + 1] + d[o + 2]) / 3 > seuil ? 255 : 0; d[o] = d[o + 1] = d[o + 2] = g; d[o + 3] = 255; }
        pctx.putImageData(im, 0, 0);
        return lireMoteur();
      }
      for (let o = 0; o < d.length; o += 4) {
        const v = (d[o] + d[o + 1] + d[o + 2]) / 3 / fond, g = dur ? (v < dur ? 0 : 255) : Math.max(0, Math.min(255, ((v - noir) / (0.92 - noir)) * 255));
        d[o] = d[o + 1] = d[o + 2] = g; d[o + 3] = 255;
      }
      pctx.putImageData(im, 0, 0);
      return lireMoteur();
    };
    // une ligne illisible est relue autrement (taille et contraste différents)
    const utile = (t) => /\d{4,5}|\d\s?[h:]\s?\d|^\W{0,2}t\s?s\b|\d{1,2}\s?-\s?[a-z]{3}|min|tention|ffecti/i.test(t);
    const lus = [];
    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      if (progres && i % 5 === 0) progres(`Lecture de l'horaire : ${Math.round((i / lignes.length) * 100)} %`);
      let t = await lirePiece(l, natif ? 48 : 32, 0.3);
      for (const [hh, nn, ot, fl, du, br] of [[36, 0, false, false, 0.6], [36, 0, false, false, 0, true], [24, 0.45], [32, 0, true], [40, 0.2], [40, 0, true, true]]) { if (utile(t)) break; const t2 = await lirePiece(l, hh, nn, ot, fl, du, br); if (utile(t2)) t = t2; }
      lus.push({ ...l, t });
    }
    // Tesseract : chaque matricule est relu deux autres fois (tailles et contrastes différents, chiffres seulement);
    // on garde la lecture majoritaire. Sans majorité, la ligne est marquée « à vérifier ».
    const nombres = (t) => (t.replace(/\d{1,2}\s?[:.h]\s?\d{0,2}/g, " ").match(/\d{4,5}/g) || []);
    const aRevoir = natif ? [] : lus.filter((l) => nombres(l.t).length === 1);
    if (aRevoir.length) {
      await w.setParameters({ tessedit_char_whitelist: "0123456789 SRPEMUTFOAsrpemutfoah:-" });
      for (let i = 0; i < aRevoir.length; i++) {
        const l = aRevoir[i], n0 = nombres(l.t)[0];
        if (progres && i % 5 === 0) progres(`Vérification des matricules : ${Math.round((i / aRevoir.length) * 100)} %`);
        const n1 = nombres(await lirePiece(l, 40, 0, false, false, 0.6))[0];
        let gagnant = n1 === n0 ? n0 : null;
        if (!gagnant) {
          const n2 = nombres(await lirePiece(l, 36, 0, false, false, 0, true))[0];
          gagnant = n2 && (n2 === n0 || n2 === n1) ? n2 : null;
        }
        if (gagnant) l.t = l.t.replace(n0, gagnant); else l.doute = true;
      }
      await w.setParameters({ tessedit_char_whitelist: "" });
    }
    couleursLignes(ctx, W, H, lus); // couleur de fond de chaque case (catégories de la feuille)
    c.width = 0; piece.width = 0;
    diag.lisibles = lus.filter((l) => utile(l.t)).length / Math.max(1, lus.length);
    const q = interpreterTableauPoste(lus, debutIso, diag);
    if (q) q.lecteur = natif ? "vision" : "tesseract";
    return q;
  }
  let tesseractCharge = null;
  function chargerTesseract() {
    if (window.Tesseract) return Promise.resolve();
    return (tesseractCharge ||= new Promise((ok, ko) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js"; s.onload = ok; s.onerror = () => { tesseractCharge = null; ko(new Error("Le module de lecture n'a pas pu être chargé.")); }; document.head.appendChild(s); }));
  }
  // Ce qu'il faut corriger pour une meilleure photo (mesuré sur la photo elle-même)
  function conseilsPhoto(d) {
    const c = [];
    if (!d || !d.lignes) return c;
    if (d.lumiere < 120) c.push({ grave: d.lumiere < 80, t: "Photo trop sombre : allumez ou approchez-vous d'une lumière (sans flash qui reflète)." });
    if (d.nettete && d.nettete < 0.28) c.push({ grave: d.nettete < 0.22, t: "Photo floue : tenez le téléphone immobile et touchez l'écran sur la feuille pour faire la mise au point." });
    if (d.texte && d.texte < 10) c.push({ grave: d.texte < 5, t: "Chiffres trop petits sur la photo : approchez-vous (la feuille doit remplir l'écran) et utilisez la photo originale, pas une capture d'écran." });
    if (d.angle > 3) c.push({ grave: d.angle > 4.5, t: "Photo de biais : placez-vous bien en face de la feuille." });
    if (d.sansDates) c.push({ grave: true, t: "Les dates en haut des colonnes ne sont pas lisibles : la rangée des dates (ex. « 29-nov ») doit être dans la photo." });
    else if (d.jours && d.jours < 5) c.push({ grave: false, t: `Seulement ${d.jours} journée${d.jours > 1 ? "s" : ""} trouvée${d.jours > 1 ? "s" : ""} : prenez toute la largeur de la feuille, de la première à la dernière date.` });
    if (d.lisibles !== undefined && d.lisibles < 0.35) c.push({ grave: d.lisibles < 0.2, t: "Beaucoup de cases illisibles : feuille à plat, bien éclairée, sans reflet ni ombre." });
    return c;
  }
  // Lecture d'une photo d'horaire, sur l'appareil : grille (case par case) ou liste (ligne par ligne)
  async function lireHoraire(canvas, debutIso, progres) {
    const diag = {};
    const avecConseils = (r) => ({ ...r, conseils: conseilsPhoto(diag) });
    await chargerTesseract();
    let w = null, echec;
    const erreur = new Promise((_, ko) => { echec = ko; setTimeout(() => ko(new Error("délai dépassé")), 300000); });
    try {
      w = await Promise.race([window.Tesseract.createWorker("fra", 1, { errorHandler: (e) => echec(new Error(String((e && e.message) || e))) }), erreur]);
      // horaire de poste en tableau (jours en colonnes, relèves, matricules, TS) : lu ligne par ligne
      try {
        const t = await lireTableauPoste(canvas, debutIso, w, progres, erreur, diag);
        if (t && t.length >= 3) return avecConseils({ quarts: t, mode: "tableau", lecteur: t.lecteur, categories: t.categories || [], effectifs: t.effectifs || [] });
      } catch (e) { if (/délai/.test(String(e && e.message))) throw e; }
      if (progres) progres("Lecture de l'horaire…");
      await w.setParameters({ tessedit_pageseg_mode: "11", tessedit_char_whitelist: "" });
      const a = await Promise.race([w.recognize(canvas), erreur]);
      const mots = (a.data.words || []).map((m) => ({ t: m.text, x: m.bbox.x0, y: m.bbox.y0, w: m.bbox.x1 - m.bbox.x0, h: m.bbox.y1 - m.bbox.y0 }));
      const g = detecterGrille(mots, debutIso);
      if (g) {
        await w.setParameters({ tessedit_pageseg_mode: "10", tessedit_char_whitelist: "JSNXT0123456789" });
        const quarts = [], total = g.rangees.length * g.colonnes.length;
        let k = 0;
        for (const r of g.rangees) for (const c of g.colonnes) {
          k++; if (progres && k % 4 === 0) progres(`Lecture des cases : ${k} / ${total}`);
          const larg = g.pas * 0.5, haut = Math.min(g.hauteur * 0.6, r.h * 2.2);
          const rect = { left: Math.max(0, Math.round(c.x - larg / 2)), top: Math.max(0, Math.round(r.y - haut / 2)), width: Math.round(larg), height: Math.round(haut) };
          const { data } = await Promise.race([w.recognize(canvas, { rectangle: rect }), erreur]);
          const t = (data.text || "").replace(/[^A-Z0-9]/g, "");
          if (!t) continue;
          // Rangée de TS : « TS », « X » ou un nombre de places (2 à 9); un trait de bordure lu comme « 1 » ou « T » est ignoré
          if (r.ts) { if (/^(TS|X|[2-9])$/.test(t)) quarts.push({ jour: c.iso, debut: "", fin: "", code: "X", ts: true, places: /^[2-9]$/.test(t) ? +t : 1, auto: true }); continue; }
          const code = t === "TS" ? "X" : t.replace(/^JR$/, "J").replace(/^NT$/, "N");
          if (/^[JSNX]$/.test(code)) quarts.push({ jour: c.iso, debut: "", fin: "", code, matricule: r.mat, ts: false, auto: true });
        }
        return avecConseils({ quarts, mode: "grille" });
      }
      await w.setParameters({ tessedit_pageseg_mode: "3" });
      const b = await Promise.race([w.recognize(canvas), erreur]);
      const lignes = (b.data.lines || []).map((l) => ({ t: l.text, x: l.bbox.x0 / canvas.width, y: l.bbox.y0 / canvas.height, w: (l.bbox.x1 - l.bbox.x0) / canvas.width, h: (l.bbox.y1 - l.bbox.y0) / canvas.height }));
      return avecConseils({ quarts: analyserHoraire(lignes, debutIso), mode: "liste" });
    } finally { if (w) w.terminate().catch(() => {}); }
  }
  function montrerConseilsPhoto(conseils, nb) {
    const el = $("#pub-photo-conseils");
    if (!conseils || !conseils.length) { el.hidden = true; el.innerHTML = ""; return; }
    const grave = conseils.some((c) => c.grave);
    el.className = "pub-conseils" + (grave ? " pub-conseils-grave" : "");
    el.innerHTML = `<b>${grave ? "Reprenez la photo" : "Pour une lecture plus fiable"}${nb && grave ? " : la lecture risque d'avoir des erreurs" : ""}</b><ul>${conseils.map((c) => `<li>${esc(c.t)}</li>`).join("")}</ul>`;
    el.hidden = false;
  }
  $("#pub-photo").addEventListener("click", () => { $("#pub-photo-conseils").hidden = true; $("#pub-photo-fichier").click(); });
  // Choisir une photo déjà prise (photothèque ou fichiers) : même lecture que la caméra
  $("#pub-photo-galerie-btn").addEventListener("click", () => { $("#pub-photo-conseils").hidden = true; $("#pub-photo-galerie").click(); });
  $("#pub-photo-galerie").addEventListener("change", (e) => {
    if (!e.target.files || !e.target.files.length) return;
    const cible = $("#pub-photo-fichier"), dt = new DataTransfer(); dt.items.add(e.target.files[0]); cible.files = dt.files; e.target.value = "";
    cible.dispatchEvent(new Event("change"));
  });
  $("#pub-photo-fichier").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const etatP = $("#pub-photo-etat"), btn = $("#pub-photo");
    btn.disabled = true; etatP.textContent = "Lecture de l'horaire… (la première fois, le module de lecture se télécharge : quelques secondes)";
    let canvas = null, lignes = null;
    try {
      canvas = await preparerPhoto(f, 4200); // un horaire a beaucoup de petits chiffres : pleine résolution
      const lu = await lireHoraire(canvas, $("#pub-debut").value || aujourdhuiISO(), (t) => (etatP.textContent = t));
      const qs = lu.quarts;
      montrerConseilsPhoto(lu.conseils, qs.length);
      if (!qs.length) { etatP.textContent = lu.conseils.length ? "Aucun quart reconnu : reprenez la photo en suivant les conseils ci-dessus." : "Aucun quart reconnu. Reprenez la photo bien à plat et éclairée, ou entrez les quarts à la main."; return; }
      const jours = qs.map((q) => q.jour).sort();
      $("#pub-debut").value = jours[0] < $("#pub-debut").value ? jours[0] : $("#pub-debut").value;
      if (jours[jours.length - 1] > $("#pub-fin").value) $("#pub-fin").value = jours[jours.length - 1];
      const tb = $("#pub-table tbody");
      // La ligne vide de départ est remplacée
      $$("tr", tb).forEach((tr) => { if (!$(".pq-mat", tr).value && !$(".pq-debut", tr).value && !$(".pq-ts", tr).checked) tr.remove(); });
      pubCats = (lu.categories || []).map((c) => ({ nom: c.nom, coul: c.coul.slice() })); rendreCatsPub();
      pubEffectifs = (lu.effectifs || []).slice();
      qs.forEach((q) => tb.appendChild(ligneQuartPub(q)));
      majComptePub();
      etatP.textContent = `${qs.length} quart${qs.length > 1 ? "s" : ""} lu${qs.length > 1 ? "s" : ""} sur la photo (${lu.mode === "tableau" ? `horaire du poste en tableau, lu par ${lu.lecteur === "vision" ? "Vision d'Apple" : "le lecteur du navigateur"}` : lu.mode === "grille" ? "horaire en grille" : "horaire en liste"}, lignes surlignées). Vérifiez chaque ligne avant de publier${lu.mode === "grille" ? " et ajoutez les heures des quarts" : lu.mode === "tableau" ? ` : les matricules écrits à la main sont souvent mal lus${lu.quarts.some((q) => q.doute) ? `, et ${lu.quarts.filter((q) => q.doute).length} matricule(s) en orange sont incertains` : ""}` : ""}${pubEffectifs.length ? `. ${pubEffectifs.length} effectif${pubEffectifs.length > 1 ? "s" : ""} requis lu${pubEffectifs.length > 1 ? "s" : ""} (minimums)` : ""}${pubCats.length ? `. ${pubCats.length} catégorie${pubCats.length > 1 ? "s" : ""} de la feuille trouvée${pubCats.length > 1 ? "s" : ""} (couleurs) : vérifiez leurs noms` : ""}. La photo a été effacée.`;
    } catch (err) {
      etatP.textContent = "Lecture impossible : " + String((err && err.message) || err).replace(/^Error:\s*/, "") + ". Entrez les quarts à la main.";
    } finally {
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      lignes = null; btn.disabled = false;
    }
  });

  /* ---------------- Administration ---------------- */
  let filtreAdmin = "en_attente";
  $$(".filtres button").forEach((b) => b.addEventListener("click", () => {
    filtreAdmin = b.dataset.filtre;
    $$(".filtres button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    initAdmin();
  }));

  async function compterAttente() {
    const { count } = await sb.from("profiles").select("id", { count: "exact", head: true }).eq("statut", "en_attente");
    const b = $("#badge-attente");
    b.textContent = count || "";
    b.hidden = !count;
    $("#badge-menu").textContent = count || ""; $("#badge-menu").hidden = !count;
    $("#badge-nav-admin").textContent = count || ""; $("#badge-nav-admin").hidden = !count;
    compteurs.demandes = count || 0;
    majPastille();
  }

  let comptesAdmin = [];
  const dateFr = (d) => d ? new Date(d).toLocaleString("fr-CA", { dateStyle: "medium", timeStyle: "short" }) : "—";
  const NOM_STATUT = { en_attente: "En attente", approuve: "Approuvé", refuse: "Refusé", bloque: "Bloqué" };

  let rappelsAdmin = new Map(); // rappels de confirmation déjà envoyés (date, nombre)
  async function initAdmin() {
    if (!etat.profil || etat.profil.role !== "admin") return;
    const el = $("#admin-liste");
    const { data, error } = await sb.rpc("admin_comptes");
    if (error) { el.innerHTML = `<p class="vide">${esc(traduireErreur(error))}</p>`; return; }
    comptesAdmin = data || [];
    { const { data: rp } = await sb.from("rappels_confirmation").select("user_id, envoye_le, nombre");
      rappelsAdmin = new Map((rp || []).map((r) => [r.user_id, r])); }
    remplirCorpsAdmin();
    const tousComptes = comptesAdmin;
    const vus = tousComptes.filter((p) => corpsVisible(corpsDe(p)));
    const compte = (st) => vus.filter((p) => p.statut === st).length;
    const enAttenteTous = tousComptes.filter((p) => p.statut === "en_attente").length;
    $("#nb-attente").textContent = compte("en_attente");
    $("#nb-approuve").textContent = compte("approuve");
    $("#nb-refuse").textContent = compte("refuse");
    $("#nb-bloque").textContent = compte("bloque");
    const b = $("#badge-attente"); b.textContent = enAttenteTous || ""; b.hidden = !enAttenteTous;
    compteurs.demandes = enAttenteTous; majPastille();
    $("#badge-menu").textContent = enAttenteTous || ""; $("#badge-menu").hidden = !enAttenteTous;
    $("#badge-nav-admin").textContent = enAttenteTous || ""; $("#badge-nav-admin").hidden = !enAttenteTous;
    $("#adm-onglet-nb").textContent = compte("en_attente") || ""; $("#adm-onglet-nb").hidden = !compte("en_attente");
    // Confirmation du courriel (colonne lue directement : l'administrateur voit tous les profils)
    const { data: verif } = await sb.from("profiles").select("id, courriel_verifie_le, derniere_activite_le");
    const verifies = new Map((verif || []).map((v) => [v.id, v]));
    comptesAdmin.forEach((p) => { const v = verifies.get(p.id) || {}; p.courriel_verifie_le = v.courriel_verifie_le || null; p.derniere_activite_le = v.derniere_activite_le || null; });
    // Loi 25 (art. 23) : comptes sans activité depuis plus de 24 mois, à aviser puis supprimer
    const limiteInactif = Date.now() - 730 * 864e5;
    const inactif = (p) => p.statut === "approuve" && p.role !== "admin" && new Date(p.derniere_activite_le || p.cree_le).getTime() < limiteInactif;
    $("#nb-inactif").textContent = vus.filter(inactif).length;
    const nonConfirme = (p) => !p.courriel_verifie_le && (p.statut === "approuve" || p.statut === "en_attente");
    $("#nb-non-confirme").textContent = vus.filter(nonConfirme).length;
    // Partages de l'app : qui a partagé, combien de collègues inscrits ou approuvés, mois gratuits gagnés
    const { data: parr } = await sb.rpc("admin_parrainages");
    $("#nb-partages").textContent = (parr || []).length;
    if (filtreAdmin === "partages") {
      const st = { approuve: "approuvé", en_attente: "en attente", refuse: "refusé", bloque: "bloqué" };
      el.innerHTML = (parr || []).length ? `<p class="aide">Membres qui ont touché « Partager à mes amis policiers » ou dont un collègue s'est inscrit avec leur lien. 1 mois gratuit par collègue approuvé (maximum 12), à appliquer quand l'app deviendra payante.</p>` + parr.map((x) => `<div class="demande parrainage">
          <div><h4>${esc(x.nom)}</h4>
            <div class="meta"><span>${esc(x.corps || "—")}${x.unite ? " · " + esc(x.unite) : ""}</span>
              <span>Partagé <b>${x.partages}</b> fois${x.dernier_partage_le ? ` · dernier le ${esc(new Date(x.dernier_partage_le).toLocaleDateString("fr-CA", { day: "numeric", month: "long" }))}` : ""}</span>
              <span><b>${x.approuves}</b> approuvé${x.approuves > 1 ? "s" : ""} · <b>${x.en_attente}</b> en attente</span>
              <span class="parr-mois"><b>${x.mois}</b> mois gratuit${x.mois > 1 ? "s" : ""}</span></div>
            ${x.filleuls.length ? `<p class="parr-filleuls">Invités : ${x.filleuls.map((f) => `${esc(f.nom)} (${esc(st[f.statut] || f.statut)})`).join(", ")}</p>` : ""}
          </div></div>`).join("") : `<p class="vide">Personne n'a encore partagé l'app.</p>`;
      return;
    }
    // Trié par corps de police, puis du plus récent au plus ancien
    const liste = vus.filter((p) => (filtreAdmin === "non_confirme" ? nonConfirme(p) : filtreAdmin === "inactif" ? inactif(p) : p.statut === filtreAdmin))
      .sort((x, y) => corpsDe(x).localeCompare(corpsDe(y), "fr") || String(y.cree_le).localeCompare(String(x.cree_le)));
    const urls = await urlsAvatars(liste.map((p) => p.avatar_path));
    const { data: invs } = await sb.rpc("admin_invitations");
    const invitePar = new Map((invs || []).map((x) => [x.id, x.invite_par_nom]));
    el.innerHTML = liste.length ? liste.map((p, i) => `${i === 0 || corpsDe(liste[i - 1]) !== corpsDe(p) ? `<h4 class="groupe-corps"><span>${esc(corpsDe(p))}</span><b>${liste.filter((x) => corpsDe(x) === corpsDe(p)).length}</b></h4>` : ""}
      <div class="demande">
        <div class="personne">
          ${htmlAvatar(p, urls[i])}
          <div>
            <h4>${esc(p.nom_complet || "(sans nom)")} ${p.role === "admin" ? '<span class="type SQ">admin</span>' : ""}</h4>
            <div class="meta">
              <span>${esc(p.email)}</span>
              ${p.grade ? `<span>${esc(p.grade)}</span>` : ""}
              <span>Matricule <b>${esc(p.matricule || "—")}</b></span>
              <span>${esc(p.corps_police || "—")}${p.unite ? " · " + esc(p.unite) : ""}</span>
              <span>Demande : ${esc(dateFr(p.cree_le))}</span>
              ${invitePar.get(p.id) ? `<span class="etiquette-invite">Invité par ${esc(invitePar.get(p.id))}</span>` : ""}
              ${nonConfirme(p) ? '<span class="etiquette-alerte">Courriel non confirmé</span>' : ""}
            </div>
          </div>
        </div>
        <div class="boutons">
          ${p.statut === "en_attente" ? `<button class="btn-ok" data-id="${p.id}" data-statut="approuve">Approuver</button>
            <button class="btn-danger" data-id="${p.id}" data-statut="refuse">Refuser</button>
            <a class="btn-secondaire" href="${esc(lienMauvaisCourriel(p))}">✉︎ Mauvais courriel</a>` : ""}
          ${filtreAdmin === "non_confirme" ? `<button class="btn-secondaire" data-relance="${esc(p.email)}">Envoyer un code</button>` : ""}
          ${nonConfirme(p) ? `<a class="btn-secondaire${rappelsAdmin.has(p.id) ? " rappel-fait" : ""}" data-rappel="${p.id}" href="${esc(lienRappelConfirmation(p))}">${rappelsAdmin.has(p.id) ? "✓ Rappel envoyé · " + esc(new Date(rappelsAdmin.get(p.id).envoye_le).toLocaleDateString("fr-CA", { day: "numeric", month: "short" })) + (rappelsAdmin.get(p.id).nombre > 1 ? " (" + rappelsAdmin.get(p.id).nombre + "×)" : "") : "✉︎ Rappel"}</a>` : ""}
          ${nonConfirme(p) ? `<button class="btn-ok" data-confirmer="${p.id}" title="Vous avez vérifié l'adresse vous-même">Confirmer le courriel</button>` : ""}
          <button class="btn-secondaire" data-fiche="${p.id}">Voir le compte</button>
          ${p.role !== "admin" && p.id !== etat.session.user.id ? `<button class="btn-danger" data-supprimer="${p.id}">Supprimer définitivement</button>` : ""}
        </div>
      </div>`).join("")
      : `<p class="vide">${filtreAdmin === "en_attente" ? "Aucune demande en attente." : filtreAdmin === "non_confirme" ? "Tout le monde a confirmé son courriel." : filtreAdmin === "inactif" ? "Aucun compte inactif depuis plus de 24 mois. Quand il y en aura, écrivez au membre, puis supprimez le compte s'il ne se reconnecte pas dans les 30 jours." : "Aucun compte dans cette catégorie."}</p>`;
    $$("button[data-relance]", el).forEach((btn) => btn.addEventListener("click", async () => {
      btn.disabled = true;
      const { error } = await sb.auth.signInWithOtp({ email: btn.dataset.relance, options: { shouldCreateUser: false, emailRedirectTo: urlRetour() } });
      if (error) { btn.disabled = false; return toast(traduireErreur(error)); }
      btn.textContent = "Code envoyé";
    }));
    $$("button[data-statut]", el).forEach((btn) => btn.addEventListener("click", () => decider(btn, btn.dataset.id, btn.dataset.statut)));
    // Rappel : on note la date dès que le courriel prérédigé s'ouvre (visible sur tous vos appareils)
    $$("a[data-rappel]", el).forEach((a) => a.addEventListener("click", async () => {
      const id = a.dataset.rappel;
      const { data: t, error } = await sb.rpc("admin_noter_rappel", { p_id: id });
      if (error) return toast(traduireErreur(error));
      const r = rappelsAdmin.get(id); rappelsAdmin.set(id, { user_id: id, envoye_le: t, nombre: r ? r.nombre + 1 : 1 });
      a.classList.add("rappel-fait");
      a.textContent = "✓ Rappel envoyé · " + new Date(t).toLocaleDateString("fr-CA", { day: "numeric", month: "short" }) + (r ? " (" + (r.nombre + 1) + "×)" : "");
    }));
    $$("button[data-confirmer]", el).forEach((btn) => btn.addEventListener("click", () => confirmerCourrielAdmin(btn, btn.dataset.confirmer)));
    $$("button[data-fiche]", el).forEach((btn) => btn.addEventListener("click", () => ouvrirFiche(btn.dataset.fiche)));
    // Suppression directe depuis la liste (double toucher pour confirmer, comme dans la fiche)
    $$("button[data-supprimer]", el).forEach((btn) => confirmer(btn, "Confirmer : supprimer pour toujours", async () => {
      await actionCompte({ action: "supprimer", id: btn.dataset.supprimer });
      toast("Compte supprimé définitivement");
      await initAdmin();
    }));
    rendreAdminCorps();
    rendreModelesAdmin();
    rendreAvertAdmin();
    rendreAnnoncesAdmin();
    rendreSignalements();
    rendreProblemes();
    if (ongletAdmin === "messagerie") rendreMessagerieAdmin();
  }

  // L'administrateur confirme lui-même le courriel (ex. vérifié de vive voix) : Carte, Lois et Territoires se déverrouillent
  async function confirmerCourrielAdmin(btn, id) {
    if (btn) btn.disabled = true;
    const { error } = await sb.rpc("admin_confirmer_courriel", { p_id: id });
    if (error) { if (btn) btn.disabled = false; toast(traduireErreur(error)); return false; }
    toast("Courriel confirmé par l'administrateur");
    await initAdmin();
    return true;
  }

  // Demande en attente avec une adresse non professionnelle : courriel prérédigé pour demander l'adresse de son service
  function lienMauvaisCourriel(p) {
    const prenom = (p.nom_complet || "").trim().split(/\s+/)[0] || "";
    const corps = `Bonjour${prenom ? " " + prenom : ""},

Merci de l'intérêt que vous portez à Police Management.

Nous avons bien reçu votre demande d'accès, mais nous ne pouvons pas l'approuver pour le moment : l'adresse courriel utilisée (${p.email}) ne nous permet pas de confirmer que vous êtes membre d'un corps de police ou agent de la paix.

Pour protéger les membres et les renseignements de la plateforme, chaque compte doit être associé à une adresse courriel professionnelle, fournie par votre service de police ou votre organisation.

Pour obtenir votre accès :
1. Allez sur https://policemanagement.ca
2. Présentez une nouvelle demande avec votre adresse courriel professionnelle
3. Confirmez-la avec le code à 6 chiffres reçu par courriel

Votre demande actuelle sera ensuite retirée, de même que les renseignements qui y sont liés.

Si vous n'avez pas d'adresse professionnelle ou croyez qu'il s'agit d'une erreur, répondez simplement à ce courriel : nous trouverons une solution ensemble.

Merci de votre compréhension.

Cordialement,

Anthony Smith
Administrateur, Police Management
https://policemanagement.ca`;
    return `mailto:${encodeURIComponent(p.email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Police Management : votre demande d'accès")}&body=${encodeURIComponent(corps)}`;
  }

  // Rappel par courriel (app de courriel de l'admin) : le compte sera supprimé dans 30 jours si le courriel n'est pas confirmé
  function lienRappelConfirmation(p) {
    const prenom = (p.nom_complet || "").trim().split(/\s+/)[0] || "";
    const limite = new Date(Date.now() + 30 * 864e5).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" });
    const corps = `Bonjour${prenom ? " " + prenom : ""},

Vous avez demandé l'accès à Police Management le ${new Date(p.cree_le).toLocaleDateString("fr-CA", { day: "numeric", month: "long", year: "numeric" })}, mais votre adresse courriel n'a pas encore été confirmée. Sans cette confirmation, votre accès ne peut pas être activé.

Pour confirmer votre adresse, il suffit de :
1. Aller sur https://policemanagement.ca
2. Vous connecter avec cette adresse courriel
3. Entrer le code à 6 chiffres reçu par courriel (pensez à vérifier vos courriels indésirables)

Sans confirmation d'ici le ${limite}, votre demande et les renseignements qui y sont liés seront supprimés de façon définitive, conformément à notre politique de confidentialité. Vous pourrez toujours présenter une nouvelle demande par la suite.

Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer ce message : aucune action n'est requise.

Pour toute question, répondez simplement à ce courriel.

Cordialement,

Anthony Smith
Administrateur, Police Management
https://policemanagement.ca`;
    return `mailto:${encodeURIComponent(p.email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Police Management : confirmez votre adresse courriel")}&body=${encodeURIComponent(corps)}`;
  }

  async function decider(btn, id, statut) {
    if (btn) btn.disabled = true;
    const { error } = await sb.rpc("decider_demande", { p_id: id, p_statut: statut });
    if (error) { if (btn) btn.disabled = false; toast(traduireErreur(error)); return false; }
    toast({ approuve: "Accès approuvé", refuse: "Accès refusé", en_attente: "Remis en attente" }[statut]);
    await initAdmin();
    return true;
  }

  function motDePasseAleatoire() {
    const car = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    const v = new Uint32Array(12);
    crypto.getRandomValues(v);
    return [...v].map((n) => car[n % car.length]).join("").replace(/(.{4})(?=.)/g, "$1-");
  }

  // Bouton à double confirmation : le premier toucher arme, le second exécute
  function confirmer(btn, libelleConfirmation, action) {
    btn.addEventListener("click", async () => {
      if (btn.dataset.arme !== "1") {
        btn.dataset.arme = "1";
        btn.dataset.libelle = btn.textContent;
        btn.textContent = libelleConfirmation;
        btn.classList.add("plein");
        setTimeout(() => { if (btn.isConnected && btn.dataset.arme === "1") { btn.dataset.arme = ""; btn.textContent = btn.dataset.libelle; btn.classList.remove("plein"); } }, 5000);
        return;
      }
      btn.disabled = true;
      try { await action(); } catch (e) { toast(traduireErreur(e)); btn.disabled = false; }
    });
  }

  async function ouvrirFiche(id) {
    const p = comptesAdmin.find((c) => c.id === id);
    if (!p) return;
    const [url] = await urlsAvatars([p.avatar_path]);
    const moi = p.id === etat.profil.id;
    const ligne = (t, v) => `<dt>${t}</dt><dd>${v}</dd>`;
    $("#fc-contenu").innerHTML = `
      <div class="fc-tete">
        ${htmlAvatar(p, url, "grand")}
        <div>
          <h3 id="fc-nom">${esc(p.nom_complet || "(sans nom)")}</h3>
          <p class="ref">${esc(p.email)}</p>
          <span class="pastille-statut ${esc(p.statut)}">${esc(NOM_STATUT[p.statut] || p.statut)}</span>
          ${p.role === "admin" ? '<span class="pastille-statut approuve">Admin</span>' : ""}
        </div>
      </div>
      <dl class="fc-donnees">
        ${ligne("Grade", esc(p.grade || "—"))}
        ${ligne("Matricule", esc(p.matricule || "—"))}
        ${ligne("Corps de police", esc(p.corps_police || "—"))}
        ${ligne("Unité / poste", esc(p.unite || "—"))}
        ${ligne("Demande", esc(dateFr(p.cree_le)))}
        ${ligne("Courriel confirmé", p.courriel_verifie_le ? esc(dateFr(p.courriel_verifie_le)) : (moi ? "Non" : `Non <button class="lien" id="fc-confirmer" type="button">Confirmer moi-même</button>`))}
        ${ligne("Dernière connexion", esc(dateFr(p.derniere_connexion)))}
        ${ligne("Décision", esc(dateFr(p.decide_le)))}
        ${ligne("Compte modifié", esc(dateFr(p.modifie_le)))}
        ${p.doit_changer_mdp ? ligne("Mot de passe", "Temporaire, à changer à la prochaine connexion") : ""}
        ${ligne("Identifiant", `<span class="ref">${esc(p.id)}</span>`)}
      </dl>
      ${moi ? `<div class="fc-section"><p>C'est votre compte. Modifiez-le dans « Mon compte ».</p></div>` : `
      <div class="fc-section">
        <h4>Accès</h4>
        <div class="fc-ligne">
          ${p.statut === "bloque" ? `<button class="btn-ok" id="fc-debloquer">Débloquer</button>` : `
            ${p.statut !== "approuve" ? `<button class="btn-ok" data-fc-statut="approuve">Approuver</button>` : ""}
            ${p.statut === "approuve" ? `<button class="btn-danger" data-fc-statut="refuse">Retirer l'accès</button>` : ""}
            ${p.statut === "en_attente" ? `<button class="btn-danger" data-fc-statut="refuse">Refuser</button>` : ""}
            ${p.statut === "refuse" ? `<button class="btn-secondaire" data-fc-statut="en_attente">Remettre en attente</button>` : ""}`}
        </div>
      </div>
      ${p.email ? `<div class="fc-section">
        <h4>Courriel</h4>
        <p>Ouvre votre app de courriel avec un message déjà adressé à ${esc(p.nom_complet || "cette personne")}.</p>
        <div class="fc-ligne"><a class="btn-secondaire" id="fc-courriel" href="mailto:${encodeURIComponent(p.email).replace(/%40/g, "@")}?subject=${encodeURIComponent("Police Management")}&body=${encodeURIComponent(`Bonjour ${(p.nom_complet || "").split(" ")[0]},\n\n\n\nAnthony Smith\nAdministrateur, Police Management`)}">✉︎ Envoyer un courriel</a></div>
      </div>` : ""}
      <div class="fc-section">
        <h4>Mot de passe temporaire</h4>
        <p>La personne devra choisir son propre mot de passe à sa prochaine connexion. Transmettez-le-lui de vive voix ou par un moyen sûr.</p>
        <div class="fc-ligne">
          <input id="fc-mdp" type="text" autocomplete="off" spellcheck="false" aria-label="Mot de passe temporaire" value="${motDePasseAleatoire()}">
          <button class="btn-secondaire" id="fc-generer" type="button">Générer</button>
          <button class="btn-secondaire" id="fc-copier" type="button">Copier</button>
        </div>
        <div class="fc-ligne"><button class="btn-ok" id="fc-appliquer">Appliquer ce mot de passe</button></div>
      </div>
      <div class="fc-section">
        <h4>Bloquer ou supprimer</h4>
        <p>Bloquer empêche toute connexion et empêche la personne de refaire une demande avec ce courriel. Supprimer efface le compte, la photo et toutes les données de Supabase, définitivement.</p>
        <div class="fc-ligne">
          ${p.statut === "bloque" ? "" : `<button class="btn-danger" id="fc-bloquer">Bloquer</button>`}
          <button class="btn-danger" id="fc-supprimer">Supprimer définitivement</button>
        </div>
      </div>`}`;
    $("#fiche-compte").hidden = false;
    $("#fc-fermer").focus();
    if (moi) return;

    const recharger = async (message) => {
      toast(message);
      await initAdmin();
      if (comptesAdmin.some((c) => c.id === id)) ouvrirFiche(id); else fermerFiche();
    };
    $$("[data-fc-statut]").forEach((btn) => btn.addEventListener("click", async () => {
      if (await decider(btn, id, btn.dataset.fcStatut)) ouvrirFiche(id);
    }));
    if ($("#fc-confirmer")) $("#fc-confirmer").addEventListener("click", async (e) => { if (await confirmerCourrielAdmin(e.currentTarget, id)) ouvrirFiche(id); });
    $("#fc-generer").addEventListener("click", () => { $("#fc-mdp").value = motDePasseAleatoire(); });
    $("#fc-copier").addEventListener("click", () => copier($("#fc-mdp").value));
    $("#fc-appliquer").addEventListener("click", async (e) => {
      const v = $("#fc-mdp").value.trim();
      if (v.length < 10) return toast("Au moins 10 caractères");
      e.target.disabled = true;
      try { await actionCompte({ action: "mot_de_passe_temporaire", id, mot_de_passe: v }); await copier(v); await recharger("Mot de passe temporaire appliqué et copié"); }
      catch (err) { e.target.disabled = false; toast(traduireErreur(err)); }
    });
    if ($("#fc-debloquer")) $("#fc-debloquer").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { await actionCompte({ action: "debloquer", id }); await recharger("Compte débloqué"); }
      catch (err) { e.target.disabled = false; toast(traduireErreur(err)); }
    });
    if ($("#fc-bloquer")) confirmer($("#fc-bloquer"), "Confirmer le blocage", async () => {
      await actionCompte({ action: "bloquer", id });
      await recharger("Compte bloqué");
    });
    confirmer($("#fc-supprimer"), "Confirmer : supprimer pour toujours", async () => {
      await actionCompte({ action: "supprimer", id });
      fermerFiche();
      toast("Compte supprimé définitivement");
      await initAdmin();
    });
  }
  function fermerFiche() { $("#fiche-compte").hidden = true; }
  $("#fc-fermer").addEventListener("click", fermerFiche);
  $("#fiche-compte").addEventListener("click", (e) => { if (e.target.id === "fiche-compte") fermerFiche(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#fiche-compte").hidden) fermerFiche(); });

  const LIEN_EDITION_CORPS = "https://github.com/asmqc/Police-Management/edit/main/data/corps_police.json";
  function rendreAdminCorps() {
    $("#admin-corps").innerHTML = `
      <div class="liste-sq">${etat.corps.map((c) => `
        <details><summary>${esc(c.nom)} <span class="ref">${(c.municipalites || []).length} municipalité(s)</span></summary>
        <ul>${(c.municipalites || []).map((m) => `<li>${esc(m)}</li>`).join("") || "<li>—</li>"}</ul></details>`).join("")}
      </div>`;
  }
  $("#lien-edition-corps").href = LIEN_EDITION_CORPS;

  // Clavier ouvert (téléphone) : on cache la barre d'onglets du bas pour qu'elle ne couvre pas la zone d'écriture
  const champTexte = (el) => el && (el.tagName === "TEXTAREA" || el.isContentEditable ||
    (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|reset|range|color|file|date|time|datetime-local|month|week)$/i.test(el.type)));
  // iPhone : le clavier ne réduit pas l'écran de l'app (position fixe). On ajuste l'app à la zone visible
  // au-dessus du clavier (visualViewport), pour que la zone d'écriture reste toujours visible.
  const vv = window.visualViewport;
  const ajusterClavier = () => {
    const r = document.documentElement;
    if (!vv || !r.classList.contains("clavier")) { r.style.removeProperty("--vv-h"); r.style.removeProperty("--vv-top"); return; }
    r.style.setProperty("--vv-h", Math.round(vv.height) + "px");
    r.style.setProperty("--vv-top", Math.round(vv.offsetTop) + "px");
    const fil = document.getElementById("chat-fil");
    if (fil && document.activeElement && document.activeElement.closest && document.activeElement.closest("#vue-messages")) fil.scrollTop = fil.scrollHeight;
  };
  if (vv) { vv.addEventListener("resize", ajusterClavier); vv.addEventListener("scroll", ajusterClavier); }
  document.addEventListener("focusin", (e) => {
    if (!champTexte(e.target)) return;
    document.documentElement.classList.add("clavier");
    ajusterClavier(); setTimeout(ajusterClavier, 300); setTimeout(ajusterClavier, 650);
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      if (champTexte(document.activeElement)) return;
      document.documentElement.classList.remove("clavier"); ajusterClavier();
      window.scrollTo(0, 0);
    }, 120);
  });

  demarrer();
})();
