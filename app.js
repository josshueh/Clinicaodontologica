/* OdontoCloud MVP - frontend. Real patient records are never persisted in localStorage. */
(() => {
  const CONFIG = window.APP_CONFIG || {};
  const hasCloudConfig = Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey && window.supabase);
  const db = hasCloudConfig ? window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey) : null;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = {
    demo: false, user: null, profile: null, clinic: null, role: null,
    patients: [], histories: [], prescriptions: [], prescriptionItems: [],
    members: [], page: "dashboard", pendingOdonto: [], selectedTooth: null, historyType: "adult"
  };

  const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
  const initials = (value = "") => String(value).trim().split(/\s+/).slice(0, 2).map(p => p[0] || "").join("").toUpperCase() || "OD";
  const todayISO = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };
  const fmtDate = value => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" }) : "—";
  const fullName = p => [p.first_name, p.last_name].filter(Boolean).join(" ") || "Paciente";
  const toast = (message, isError = false) => {
    const node = document.createElement("div");
    node.className = `toast${isError ? " error" : ""}`;
    node.textContent = message;
    $("#toast-region").append(node);
    setTimeout(() => node.remove(), 3800);
  };
  const showLoading = (button, text = "Guardando…") => {
    if (!button) return () => {};
    const original = button.innerHTML;
    button.disabled = true; button.textContent = text;
    return () => { button.disabled = false; button.innerHTML = original; };
  };
  const requireCloud = () => {
    if (state.demo) return true;
    if (!db || !state.user) { toast("Inicia sesión con una cuenta conectada a la nube.", true); return false; }
    return true;
  };
  const setToday = () => {
    $("#today-label").textContent = new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  };

  function setAuthMode(signup) {
    $("#auth-name-wrap").classList.toggle("hidden", !signup);
    $("#auth-name").required = signup;
    $("#auth-title").textContent = signup ? "Crea tu cuenta" : "Inicia sesión";
    $("#auth-eyebrow").textContent = signup ? "NUEVO USUARIO" : "BIENVENIDO";
    $("#auth-subtitle").textContent = signup ? "Registra tu perfil profesional para comenzar." : "Accede a tu espacio de trabajo.";
    $("#auth-submit").innerHTML = signup ? "Crear cuenta <span>→</span>" : "Iniciar sesión <span>→</span>";
    $("#auth-switch-copy").textContent = signup ? "¿Ya tienes cuenta?" : "¿Aún no tienes cuenta?";
    $("#auth-switch").textContent = signup ? "Iniciar sesión" : "Crear cuenta";
    $("#auth-password").autocomplete = signup ? "new-password" : "current-password";
    $("#auth-form").dataset.mode = signup ? "signup" : "login";
  }

  async function handleAuthSubmit(event) {
    event.preventDefault();
    if (!db) { toast("Primero conecta Supabase siguiendo la guía README.md.", true); return; }
    const email = $("#auth-email").value.trim();
    const password = $("#auth-password").value;
    const signup = $("#auth-form").dataset.mode === "signup";
    const stop = showLoading($("#auth-submit"), signup ? "Creando cuenta…" : "Ingresando…");
    try {
      if (signup) {
        const full_name = $("#auth-name").value.trim();
        const { data, error } = await db.auth.signUp({ email, password, options: { data: { full_name } } });
        if (error) throw error;
        if (!data.session) {
          toast("Cuenta creada. Revisa tu correo para confirmar el registro y luego inicia sesión.");
          setAuthMode(false);
          return;
        }
        state.user = data.user;
        await afterLogin();
      } else {
        const { data, error } = await db.auth.signInWithPassword({ email, password });
        if (error) throw error;
        state.user = data.user;
        await afterLogin();
      }
    } catch (error) {
      toast(error.message || "No fue posible iniciar sesión.", true);
    } finally { stop(); }
  }

  async function afterLogin() {
    $("#auth-screen").classList.add("hidden");
    const { data: membership, error } = await db.from("clinic_members")
      .select("clinic_id, role, clinics(id, name, owner_id)")
      .eq("user_id", state.user.id).limit(1).maybeSingle();
    if (error) throw error;
    if (!membership?.clinics) {
      $("#workspace-gate").classList.remove("hidden");
      return;
    }
    state.clinic = membership.clinics;
    state.role = membership.role;
    await loadProfile();
    await loadData();
    showApp();
  }

  async function loadProfile() {
    const { data, error } = await db.from("profiles").select("id, full_name, license_number, specialty").eq("id", state.user.id).maybeSingle();
    if (error) throw error;
    state.profile = data || { full_name: state.user.email };
  }

  async function createClinic(event) {
    event.preventDefault();
    if (!db || !state.user) return;
    const name = $("#clinic-name").value.trim();
    const submit = $("#clinic-form button[type=submit]");
    const stop = showLoading(submit, "Creando…");
    try {
      const { data: clinic, error: clinicError } = await db.from("clinics").insert({
        name, owner_id: state.user.id
      }).select("id, name, owner_id").single();
      if (clinicError) throw clinicError;
      const { error: memberError } = await db.from("clinic_members").insert({
        clinic_id: clinic.id, user_id: state.user.id, role: "owner"
      });
      if (memberError) throw memberError;
      state.clinic = clinic; state.role = "owner";
      await loadProfile(); await loadData(); showApp();
    } catch (error) { toast(error.message || "No se pudo crear el espacio.", true); }
    finally { stop(); }
  }

  async function loadData() {
    const clinicId = state.clinic.id;
    const [patients, histories, prescriptions, items, members] = await Promise.all([
      db.from("patients").select("*").eq("clinic_id", clinicId).order("created_at", { ascending: false }),
      db.from("clinical_histories").select("*").eq("clinic_id", clinicId).order("record_date", { ascending: false }),
      db.from("prescriptions").select("*").eq("clinic_id", clinicId).order("prescription_date", { ascending: false }),
      db.from("prescription_items").select("*").eq("clinic_id", clinicId).order("created_at"),
      db.from("clinic_members").select("user_id, role, created_at, profiles(full_name, specialty, license_number)").eq("clinic_id", clinicId)
    ]);
    for (const result of [patients, histories, prescriptions, items, members]) if (result.error) throw result.error;
    state.patients = patients.data || [];
    state.histories = histories.data || [];
    state.prescriptions = prescriptions.data || [];
    state.prescriptionItems = items.data || [];
    state.members = members.data || [];
  }

  function showApp() {
    $("#workspace-gate").classList.add("hidden");
    $("#app-shell").classList.remove("hidden");
    $("#sidebar-clinic").textContent = state.clinic?.name || "Consultorio";
    const name = state.profile?.full_name || state.user?.email || "Odontólogo";
    $("#user-name").textContent = name;
    $("#user-role").textContent = roleLabel(state.role);
    $("#user-avatar").textContent = initials(name);
    $("#cloud-status").classList.toggle("demo", state.demo);
    $("#cloud-status").innerHTML = state.demo ? "<i></i> Modo demostración" : "<i></i> Nube conectada";
    setToday();
    renderPage(state.page);
  }

  function roleLabel(role) {
    return ({ owner: "Propietario", admin: "Administrador", dentist: "Odontólogo", assistant: "Asistente" })[role] || "Profesional";
  }

  function showDemo() {
    state.demo = true;
    state.user = { id: "demo-user", email: "demo@odontocloud.test" };
    state.profile = { full_name: "Dra. Valentina Ríos", license_number: "TP-123456" };
    state.clinic = { id: "demo-clinic", name: "Clínica Dental Sonrisa" };
    state.role = "owner";
    state.patients = [
      { id: "p1", first_name: "Camila", last_name: "Torres", document_number: "1.024.***.***", phone: "300 555 0182", email: "camila@example.test", birth_date: "1994-03-15", created_at: todayISO() },
      { id: "p2", first_name: "Andrés", last_name: "Mendoza", document_number: "79.***.***", phone: "301 555 0120", email: "", birth_date: "1987-08-21", created_at: todayISO() },
      { id: "p3", first_name: "Laura", last_name: "Pérez", document_number: "1.1**.***.***", phone: "310 555 0164", email: "", birth_date: "2001-01-05", created_at: todayISO() }
    ];
    state.histories = [
      { id: "h1", patient_id: "p1", record_date: todayISO(), reason: "Valoración general", diagnosis: "Registro de demostración", treatment_plan: "Ejemplo ficticio" },
      { id: "h2", patient_id: "p2", record_date: todayISO(), reason: "Control", diagnosis: "Registro de demostración", treatment_plan: "Ejemplo ficticio" }
    ];
    state.prescriptions = [{ id: "rx1", patient_id: "p1", prescription_date: todayISO(), diagnosis: "Ejemplo ficticio", professional_name: "Dra. Valentina Ríos", license_number: "TP-123456" }];
    state.prescriptionItems = [{ id: "i1", prescription_id: "rx1", medication: "Medicamento de ejemplo", strength: "—", presentation: "Ejemplo", route: "Según indicación profesional", dose: "—", frequency: "—", duration: "—", quantity: "—", instructions: "Este es un dato ficticio." }];
    state.members = [{ user_id: "demo-user", role: "owner", profiles: { full_name: "Dra. Valentina Ríos", license_number: "TP-123456" } }];
    $("#auth-screen").classList.add("hidden");
    showApp();
    toast("Estás en demostración. No introduzcas datos reales de pacientes.");
  }

  function showAuth() {
    $("#app-shell").classList.add("hidden");
    $("#workspace-gate").classList.add("hidden");
    $("#auth-screen").classList.remove("hidden");
    state.demo = false;
  }

  async function logout() {
    if (!state.demo && db) await db.auth.signOut();
    state.user = null; state.clinic = null; state.patients = [];
    showAuth();
  }

  function pageHeading(eyebrow, title, subtitle, button = "") {
    return `<div class="page-heading"><div><span class="eyebrow">${eyebrow}</span><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${button}</div></div>`;
  }

  function renderDashboard() {
    const count = state.patients.length;
    const historyCount = state.histories.length;
    const prescriptionCount = state.prescriptions.length;
    const month = todayISO().slice(0, 7);
    const recentRx = state.prescriptions.filter(r => String(r.prescription_date).startsWith(month)).length;
    const latest = [...state.patients].slice(0, 5);
    return `
      <section class="welcome-banner">
        <div><span class="eyebrow">TU ESPACIO DE TRABAJO</span><h2>Hola, ${escapeHtml((state.profile?.full_name || "odontólogo").split(" ")[0])} 👋</h2><p>Todo lo importante de tu consultorio, organizado en un solo lugar.</p></div>
        <div class="welcome-tag">📅 ${new Date().toLocaleDateString("es-CO",{day:"numeric",month:"long",year:"numeric"})}<br><strong>${escapeHtml(state.clinic.name)}</strong></div>
      </section>
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-top"><span class="stat-label">Pacientes registrados</span><span class="stat-icon">♙</span></div><div class="stat-number">${count}</div><div class="stat-foot">En este espacio de trabajo</div></div>
        <div class="stat-card"><div class="stat-top"><span class="stat-label">Historias clínicas</span><span class="stat-icon">▤</span></div><div class="stat-number">${historyCount}</div><div class="stat-foot">Registros clínicos guardados</div></div>
        <div class="stat-card"><div class="stat-top"><span class="stat-label">Recetas emitidas</span><span class="stat-icon">✚</span></div><div class="stat-number">${prescriptionCount}</div><div class="stat-foot">Documentos registrados</div></div>
        <div class="stat-card"><div class="stat-top"><span class="stat-label">Recetas este mes</span><span class="stat-icon">▦</span></div><div class="stat-number">${recentRx}</div><div class="stat-foot">Desde ${new Date().toLocaleDateString("es-CO",{month:"long"})}</div></div>
      </div>
      <div class="dashboard-grid">
        <section class="panel-card"><div class="panel-head"><div><h3>Pacientes recientes</h3><p>Últimos pacientes registrados</p></div><button class="link-button" data-page="patients">Ver todos →</button></div>
          ${latest.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>PACIENTE</th><th>DOCUMENTO</th><th>TELÉFONO</th><th></th></tr></thead><tbody>${latest.map(p=>`<tr><td><div class="patient-cell"><div class="mini-avatar">${initials(fullName(p))}</div><div><strong>${escapeHtml(fullName(p))}</strong><small>Registrado ${fmtDate(p.created_at)}</small></div></div></td><td>${escapeHtml(p.document_number||"—")}</td><td>${escapeHtml(p.phone||"—")}</td><td><button class="link-button" data-patient-id="${p.id}">Abrir</button></td></tr>`).join("")}</tbody></table></div>` : emptyState("♙","Aún no hay pacientes","Registra el primer paciente para comenzar.","new-patient")}
        </section>
        <section class="panel-card"><div class="panel-head"><div><h3>Accesos rápidos</h3><p>Acciones frecuentes</p></div></div><div class="quick-actions">
          <button class="quick-action" data-action="new-patient"><span class="quick-icon">＋</span><span><strong>Registrar paciente</strong><small>Crear una ficha de paciente</small></span><span class="arrow">→</span></button>
          <button class="quick-action" data-action="new-history"><span class="quick-icon">▤</span><span><strong>Nueva historia clínica</strong><small>Consulta y odontograma</small></span><span class="arrow">→</span></button>
          <button class="quick-action" data-action="new-prescription"><span class="quick-icon">✚</span><span><strong>Crear receta</strong><small>Emitir e imprimir una receta</small></span><span class="arrow">→</span></button>
        </div></section>
      </div>`;
  }

  function emptyState(icon, title, text, action = "") {
    return `<div class="empty-state"><div class="empty-icon">${icon}</div><strong>${title}</strong><p>${text}</p>${action ? `<button class="btn btn-primary btn-small" data-action="${action}">＋ Crear ahora</button>` : ""}</div>`;
  }

  function renderPatients() {
    return `${pageHeading("DIRECTORIO","Pacientes","Administra las fichas y consulta el historial de cada paciente.",'<button class="btn btn-primary" data-action="new-patient">＋ Nuevo paciente</button>')}
      <div class="toolbar"><div class="search-box"><input id="patient-search" type="search" placeholder="Buscar por nombre, documento o teléfono…"></div><span class="badge blue">${state.patients.length} pacientes</span></div>
      <div id="patient-results" class="patient-grid">${patientCards(state.patients)}</div>`;
  }

  function patientCards(list) {
    if (!list.length) return emptyState("♙","No se encontraron pacientes","Prueba con otro término o registra un nuevo paciente.","new-patient");
    return list.map(p=>`<button class="patient-card" data-patient-id="${p.id}"><div class="patient-card-top"><div class="mini-avatar">${initials(fullName(p))}</div><div><h3>${escapeHtml(fullName(p))}</h3><p>${escapeHtml(p.document_type||"Documento")} · ${escapeHtml(p.document_number||"Sin número")}</p></div></div><div class="patient-card-meta"><span>☎ ${escapeHtml(p.phone||"Sin teléfono")}</span><span>Ver ficha →</span></div></button>`).join("");
  }

  function renderHistories() {
    const rows = state.histories.map(h => {
      const patient = state.patients.find(p=>p.id===h.patient_id);
      const kind = h.history_type === "child" ? "Infantil" : "Adulto";
      return `<tr><td><div class="patient-cell"><div class="mini-avatar">${initials(fullName(patient||{}))}</div><div><strong>${escapeHtml(patient?fullName(patient):"Paciente")}</strong><small>${escapeHtml(h.reason||"Consulta")}</small></div></div></td><td>${fmtDate(h.record_date)}</td><td>${escapeHtml(h.diagnosis||"—")}</td><td><span class="badge blue">${kind}</span></td></tr>`;
    }).join("");
    return `${pageHeading("REGISTRO CLÍNICO","Historias clínicas","Selecciona el tipo de historia y registra la evaluación odontológica.",'')}
      <div class="history-type-grid">
        <button class="history-type-card child" data-history-type="child"><span class="history-type-icon">🧒</span><span class="eyebrow">ODONTOPEDIATRÍA</span><strong>Historia infantil</strong><small>Ficha adaptada para dentición temporal y mixta.</small><span class="history-type-cta">Crear historia infantil →</span></button>
        <button class="history-type-card adult" data-history-type="adult"><span class="history-type-icon">🦷</span><span class="eyebrow">ODONTOLOGÍA GENERAL</span><strong>Historia de adulto</strong><small>Ficha clínica con dentición permanente y evaluación periodontal.</small><span class="history-type-cta">Crear historia de adulto →</span></button>
      </div>
      <div class="toolbar history-toolbar"><div class="search-box"><input id="history-search" type="search" placeholder="Buscar historia por paciente, documento o diagnóstico…"></div><span class="badge blue">${state.histories.length} historias</span></div>
      <section class="panel-card" id="history-list">${rows ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>PACIENTE / MOTIVO</th><th>FECHA</th><th>DIAGNÓSTICO</th><th>TIPO</th></tr></thead><tbody>${rows}</tbody></table></div>` : emptyState("▤","No hay historias clínicas","Elige Historia infantil o Historia de adulto para crear el primer registro.")}</section>`;
  }

  function renderPrescriptions() {
    const rows = state.prescriptions.map(r => {
      const patient = state.patients.find(p=>p.id===r.patient_id);
      const itemCount = state.prescriptionItems.filter(i=>i.prescription_id===r.id).length;
      return `<tr><td><div class="patient-cell"><div class="mini-avatar">Rx</div><div><strong>${escapeHtml(patient?fullName(patient):"Paciente")}</strong><small>${escapeHtml(r.diagnosis||"Receta odontológica")}</small></div></div></td><td>${fmtDate(r.prescription_date)}</td><td>${itemCount} ${itemCount===1?"medicamento":"medicamentos"}</td><td><button class="link-button" data-print-rx="${r.id}">Imprimir ↗</button></td></tr>`;
    }).join("");
    return `${pageHeading("DOCUMENTOS","Recetas","Crea recetas odontológicas y vuelve a imprimirlas cuando lo necesites.",'<button class="btn btn-primary" data-action="new-prescription">＋ Nueva receta</button>')}
      <section class="panel-card">${rows ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>PACIENTE / DIAGNÓSTICO</th><th>FECHA</th><th>CONTENIDO</th><th>ACCIÓN</th></tr></thead><tbody>${rows}</tbody></table></div>` : emptyState("✚","Todavía no hay recetas","Las recetas que emitas aparecerán aquí.","new-prescription")}</section>`;
  }

  function renderTeam() {
    const canInvite = ["owner","admin"].includes(state.role);
    return `${pageHeading("ACCESOS","Equipo de trabajo","Cada profesional accede con su propio correo y contraseña.",canInvite?'<button class="btn btn-primary" data-action="invite-member">＋ Invitar usuario</button>':"")}
      <div class="notice">Los miembros de este espacio comparten el acceso a los registros de la clínica según sus permisos. Invita únicamente a personal autorizado y no compartas contraseñas.</div>
      <section class="panel-card"><div class="panel-head"><div><h3>Miembros del espacio</h3><p>${state.members.length} usuarios asociados</p></div></div>
      <div class="quick-actions">${state.members.map(m=>`<div class="team-card"><div class="team-left"><div class="avatar">${initials(m.profiles?.full_name||"OD")}</div><div><strong>${escapeHtml(m.profiles?.full_name||"Usuario")}</strong><small>${escapeHtml(m.profiles?.specialty||"Cuenta del equipo")} ${m.profiles?.license_number?"· "+escapeHtml(m.profiles.license_number):""}</small></div></div><span class="badge ${m.role==="owner"?"blue":"gray"}">${roleLabel(m.role)}</span></div>`).join("") || emptyState("♧","Sin miembros","Este espacio aún no tiene miembros.")}</div></section>`;
  }

  function renderPage(page) {
    state.page = page;
    const pages = { dashboard: renderDashboard, patients: renderPatients, histories: renderHistories, prescriptions: renderPrescriptions, team: renderTeam };
    const labels = { dashboard: "Panel principal", patients: "Pacientes", histories: "Historias clínicas", prescriptions: "Recetas", team: "Equipo" };
    $("#page-crumb").textContent = labels[page] || "Panel principal";
    $$(".nav-link").forEach(button => button.classList.toggle("active", button.dataset.page === page));
    $("#page-content").innerHTML = (pages[page] || renderDashboard)();
    if (page === "patients") $("#patient-search")?.addEventListener("input", e => {
      const q = e.target.value.toLowerCase();
      const filtered = state.patients.filter(p => `${fullName(p)} ${p.document_number||""} ${p.phone||""}`.toLowerCase().includes(q));
      $("#patient-results").innerHTML = patientCards(filtered);
    });
    if (page === "histories") $("#history-search")?.addEventListener("input", e => {
      const q = e.target.value.toLowerCase().trim();
      const filtered = state.histories.filter(h => {
        const patient = state.patients.find(p=>p.id===h.patient_id) || {};
        return `${fullName(patient)} ${patient.document_number||""} ${h.reason||""} ${h.diagnosis||""}`.toLowerCase().includes(q);
      });
      const list = $("#history-list");
      if (!list) return;
      list.innerHTML = filtered.length ? `<div class="table-wrap"><table class="data-table"><thead><tr><th>PACIENTE / MOTIVO</th><th>FECHA</th><th>DIAGNÓSTICO</th><th>TIPO</th></tr></thead><tbody>${filtered.map(h=>{
        const patient=state.patients.find(p=>p.id===h.patient_id);
        return `<tr><td><div class="patient-cell"><div class="mini-avatar">${initials(fullName(patient||{}))}</div><div><strong>${escapeHtml(patient?fullName(patient):"Paciente")}</strong><small>${escapeHtml(h.reason||"Consulta")}</small></div></div></td><td>${fmtDate(h.record_date)}</td><td>${escapeHtml(h.diagnosis||"—")}</td><td><span class="badge blue">${h.history_type==="child"?"Infantil":"Adulto"}</span></td></tr>`;
      }).join("")}</tbody></table></div>` : emptyState("⌕","Sin resultados","Prueba con otro nombre, documento o diagnóstico.");
    });
  }

  function openModal(title, eyebrow, body) {
    $("#modal-title").textContent = title;
    $("#modal-eyebrow").textContent = eyebrow;
    $("#app-modal").classList.toggle("clinical-modal", title.toLowerCase().includes("historia clínica"));
    $("#modal-body").innerHTML = body;
    const dialog = $("#app-modal");
    if (!dialog.open) dialog.showModal();
  }
  function closeModal() { $("#app-modal").close(); $("#modal-body").innerHTML = ""; $("#app-modal").classList.remove("clinical-modal"); }

  function newPatientModal() {
    openModal("Registrar paciente","NUEVA FICHA",`
      <form id="patient-form">
        <div class="form-grid">
          <div class="form-section-title">Información personal</div>
          <div class="field"><label>Nombres *</label><input name="first_name" required maxlength="100"></div>
          <div class="field"><label>Apellidos *</label><input name="last_name" required maxlength="100"></div>
          <div class="field"><label>Tipo de documento</label><select name="document_type"><option value="CI">Cédula de Identidad</option><option value="CE">Cédula de extranjería</option><option value="Pasaporte">Pasaporte</option><option value="Otro">Otro</option></select></div>
          <div class="field"><label>Número de documento</label><input name="document_number" maxlength="40"></div>
          <div class="field"><label>Fecha de nacimiento</label><input name="birth_date" type="date" max="${todayISO()}"></div>
          <div class="field"><label>Sexo (opcional)</label><select name="sex"><option value="">No especificado</option><option value="F">Femenino</option><option value="M">Masculino</option><option value="Otro">Otro</option></select></div>
          <div class="form-section-title">Contacto</div>
          <div class="field"><label>Teléfono</label><input name="phone" type="tel"></div>
          <div class="field"><label>Correo electrónico</label><input name="email" type="email"></div>
          <div class="field full"><label>Dirección</label><input name="address"></div>
          <div class="field"><label>Contacto de emergencia</label><input name="emergency_contact"></div>
          <div class="field"><label>Teléfono de emergencia</label><input name="emergency_phone" type="tel"></div>
          <div class="field full"><label>Notas administrativas</label><textarea name="notes" placeholder="Información de contacto u observaciones no clínicas."></textarea></div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar paciente</button></div>
      </form>`);
  }

  async function savePatient(event) {
    event.preventDefault();
    if (!requireCloud()) return;
    const form = event.target;
    const stop = showLoading(form.querySelector('button[type="submit"]'));
    const raw = Object.fromEntries(new FormData(form).entries());
    const payload = Object.fromEntries(Object.entries(raw).map(([k,v])=>[k, v === "" ? null : v]));
    try {
      let patient;
      if (state.demo) {
        patient = { ...payload, id: `demo-${Date.now()}`, clinic_id: state.clinic.id, created_at: new Date().toISOString() };
        state.patients.unshift(patient);
      } else {
        const { data, error } = await db.from("patients").insert({ ...payload, clinic_id: state.clinic.id, created_by: state.user.id }).select("*").single();
        if (error) throw error;
        patient = data; state.patients.unshift(data);
      }
      closeModal(); renderPage("patients"); toast(`Paciente ${fullName(patient)} guardado.`);
    } catch (error) { toast(error.message || "No se pudo guardar el paciente.", true); }
    finally { stop(); }
  }

  function openPatientDetail(id) {
    const patient = state.patients.find(p=>p.id===id);
    if (!patient) return;
    const histories = state.histories.filter(h=>h.patient_id===id);
    const prescriptions = state.prescriptions.filter(r=>r.patient_id===id);
    openModal(fullName(patient),"FICHA DEL PACIENTE",`
      <div class="detail-grid">
        <div class="detail-item"><span>Documento</span><strong>${escapeHtml(patient.document_type||"—")} ${escapeHtml(patient.document_number||"—")}</strong></div>
        <div class="detail-item"><span>Fecha de nacimiento</span><strong>${fmtDate(patient.birth_date)}</strong></div>
        <div class="detail-item"><span>Teléfono</span><strong>${escapeHtml(patient.phone||"—")}</strong></div>
        <div class="detail-item"><span>Correo</span><strong>${escapeHtml(patient.email||"—")}</strong></div>
        <div class="detail-item"><span>Dirección</span><strong>${escapeHtml(patient.address||"—")}</strong></div>
        <div class="detail-item"><span>Registrado</span><strong>${fmtDate(patient.created_at)}</strong></div>
      </div>
      <div class="panel-head"><div><h3>Documentos asociados</h3><p>${histories.length} historias clínicas · ${prescriptions.length} recetas</p></div></div>
      <div class="quick-actions">
        <button class="quick-action" data-action="history-for-patient" data-id="${id}"><span class="quick-icon">▤</span><span><strong>Nueva historia clínica</strong><small>Registrar consulta y odontograma</small></span><span class="arrow">→</span></button>
        <button class="quick-action" data-action="prescription-for-patient" data-id="${id}"><span class="quick-icon">✚</span><span><strong>Nueva receta</strong><small>Crear prescripción para este paciente</small></span><span class="arrow">→</span></button>
      </div>
      ${patient.notes?`<p class="muted" style="font-size:10px;margin:16px 0 0">Notas: ${escapeHtml(patient.notes)}</p>`:""}`);
  }

  const upperTeeth = ["18","17","16","15","14","13","12","11","21","22","23","24","25","26","27","28"];
  const lowerTeeth = ["48","47","46","45","44","43","42","41","31","32","33","34","35","36","37","38"];
  const upperChildTeeth = ["55","54","53","52","51","61","62","63","64","65"];
  const lowerChildTeeth = ["85","84","83","82","81","71","72","73","74","75"];
  function odontogramMarkup(type = state.historyType) {
    const child = type === "child";
    const rows = child ? [
      ["DENTICIÓN TEMPORAL · SUPERIOR", upperChildTeeth],
      ["DENTICIÓN TEMPORAL · INFERIOR", lowerChildTeeth],
      ["DENTICIÓN PERMANENTE · SUPERIOR", upperTeeth],
      ["DENTICIÓN PERMANENTE · INFERIOR", lowerTeeth]
    ] : [["MAXILAR SUPERIOR", upperTeeth],["MAXILAR INFERIOR", lowerTeeth]];
    const toothButtons = list => list.map(code=>{
      const marked = state.pendingOdonto.some(o=>o.tooth_code===code);
      return `<button type="button" class="tooth${state.selectedTooth===code?" selected":""}${marked?" has-finding":""}" data-tooth="${code}" aria-label="Seleccionar pieza ${code}"><span class="tooth-code">${code}</span><svg class="tooth-shape" viewBox="0 0 32 42" aria-hidden="true"><path d="M8 3.5C4.5 4.5 3 8 4 13l2.2 17.5c.4 3.3 2.1 6 4 6 2.3 0 2.7-8.2 5.8-8.2s3.5 8.2 5.8 8.2c1.9 0 3.6-2.7 4-6L28 13c1-5-0.5-8.5-4-9.5-2.7-.8-5.2 1.1-8 1.1S10.7 2.7 8 3.5Z" fill="currentColor" fill-opacity=".10" stroke="currentColor" stroke-width="1.5"/><path d="M9 9c2.2 1.4 4.4 1.5 7 1.5s4.8-.1 7-1.5" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="1"/></svg><small>${marked?"Hallazgo":"Seleccionar"}</small></button>`;
    }).join("");
    return `<div class="odontogram-wrap"><div class="odontogram-title"><div><span class="eyebrow">EVALUACIÓN DENTAL</span><strong>${child?"Odontograma infantil · dentición temporal y permanente":"Odontograma adulto · dentición permanente"}</strong></div><span>${state.pendingOdonto.length} hallazgos</span></div>
      ${rows.map(([label,teeth])=>`<div class="arch-label">${label}</div><div class="tooth-row ${teeth.length===10?"tooth-row-child":""}">${toothButtons(teeth)}</div>`).join("")}
      <div class="selected-tooth-note" id="selected-tooth-note">${state.selectedTooth?`Pieza seleccionada: ${state.selectedTooth}`:"Selecciona una pieza para registrar sus hallazgos y datos periodontales."}</div>
      <div class="periodontal-editor">
        <div class="field"><label>Hallazgo / condición</label><select id="tooth-finding"><option value="Sano">Sano</option><option value="Caries">Caries</option><option value="Restauración">Restauración</option><option value="Ausente">Ausente</option><option value="Fractura">Fractura</option><option value="Corona">Corona</option><option value="Endodoncia">Endodoncia</option><option value="Implante">Implante</option><option value="Extracción indicada">Extracción indicada</option><option value="Prótesis">Prótesis</option><option value="Gingivitis">Gingivitis</option><option value="Recesión gingival">Recesión gingival</option><option value="Movilidad">Movilidad</option><option value="Otro">Otro</option></select></div>
        <div class="field"><label>Superficie</label><select id="tooth-surface"><option value="">No aplica</option><option value="O">Oclusal</option><option value="M">Mesial</option><option value="D">Distal</option><option value="V">Vestibular</option><option value="L">Lingual / palatina</option><option value="Múltiple">Múltiple</option></select></div>
        <div class="field"><label>Profundidad de sondaje (mm)</label><input id="tooth-depth" type="number" min="0" max="15" step="1" placeholder="Ej. 3"></div>
        <div class="field"><label>Recesión gingival (mm)</label><input id="tooth-recession" type="number" min="0" max="15" step="1" placeholder="Ej. 0"></div>
        <div class="field"><label>Movilidad</label><select id="tooth-mobility"><option value="0">0</option><option value="I">Grado I</option><option value="II">Grado II</option><option value="III">Grado III</option></select></div>
        <div class="field"><label>Sangrado al sondaje</label><select id="tooth-bleeding"><option value="No">No</option><option value="Sí">Sí</option></select></div>
        <div class="field"><label>Placa</label><select id="tooth-plaque"><option value="No registrada">No registrada</option><option value="Leve">Leve</option><option value="Moderada">Moderada</option><option value="Abundante">Abundante</option></select></div>
        <div class="field"><label>Cálculo</label><select id="tooth-calculus"><option value="No registrado">No registrado</option><option value="Leve">Leve</option><option value="Moderado">Moderado</option><option value="Abundante">Abundante</option></select></div>
        <div class="field full"><label>Observaciones clínicas</label><input id="tooth-notes" placeholder="Detalle del hallazgo, caras afectadas u observaciones"></div>
        <div class="field full"><button class="btn btn-primary btn-small" type="button" id="add-tooth-finding" ${state.selectedTooth?"":"disabled"}>＋ Registrar hallazgo de la pieza seleccionada</button></div>
      </div>
      <div class="finding-list">${state.pendingOdonto.length?state.pendingOdonto.map(o=>`<span class="finding-chip"><b>${escapeHtml(o.tooth_code)}</b> ${escapeHtml(o.finding)} <button type="button" data-remove-tooth="${escapeHtml(o.tooth_code)}" aria-label="Quitar">×</button></span>`).join(""):`<span class="muted">Los hallazgos registrados aparecerán aquí.</span>`}</div>
      <p class="odontogram-help">Registra los valores observados durante la exploración. Verifica cada medición y hallazgo antes de guardar.</p>
    </div>`;
  }

  const clinicalDropdownOptions = {
    diseases: [
      "Hipertensión arterial", "Diabetes mellitus", "Asma", "Cardiopatía", "Arritmias cardíacas",
      "Trastornos tiroideos", "Enfermedad renal crónica", "Enfermedad hepática", "Epilepsia",
      "Coagulopatía", "Trastorno de coagulación", "Inmunosupresión", "Osteoporosis",
      "Enfermedad autoinmune", "VIH", "Embarazo", "Cáncer / antecedente oncológico",
      "Ansiedad", "Depresión", "Reflujo gastroesofágico", "Ninguna referida"
    ],
    medications: [
      "Losartán", "Metformina", "Levotiroxina", "Amlodipino", "Enalapril", "Atorvastatina",
      "Aspirina / ácido acetilsalicílico", "Warfarina", "Insulina", "Omeprazol", "Salbutamol",
      "Clopidogrel", "Rivaroxabán", "Apixabán", "Prednisona", "Anticonceptivos hormonales",
      "Bisfosfonatos", "Ninguno referido"
    ],
    allergies: [
      "Penicilina", "Amoxicilina", "AINEs", "Anestésicos locales", "Látex", "Sulfas",
      "Clorhexidina", "Yodo", "Polen", "Ácaros", "Alimentos", "Metales", "Ninguna referida"
    ],
    habits: [
      "Tabaquismo", "Consumo de alcohol", "Bruxismo", "Onicofagia", "Respiración bucal",
      "Succión digital", "Morder objetos / uñas", "Consumo frecuente de bebidas azucaradas",
      "Higiene oral irregular", "Uso de prótesis removible", "Ninguno referido"
    ]
  };

  const normalizeSearch = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").trim();

  function clinicalDropdownMarkup(name, key, placeholder) {
    const safeName = escapeHtml(name);
    const safeKey = escapeHtml(key);
    return `<div class="clinical-dropdown" data-clinical-dropdown data-options="${safeKey}" data-selected="[]">
      <div class="clinical-dropdown-control">
        <div class="clinical-dropdown-chips" data-dropdown-chips><span class="clinical-dropdown-placeholder">Sin selección</span></div>
        <input class="clinical-dropdown-search" type="search" autocomplete="off" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(placeholder)}">
        <button class="clinical-dropdown-toggle" type="button" data-dropdown-toggle aria-label="Mostrar opciones" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
      </div>
      <div class="clinical-dropdown-menu" hidden>
        <div class="clinical-dropdown-options" role="listbox" aria-multiselectable="true"></div>
        <div class="clinical-dropdown-help">Puedes seleccionar varias opciones o escribir un valor personalizado.</div>
      </div>
      <input type="hidden" class="clinical-dropdown-value" name="${safeName}" value="">
    </div>`;
  }

  function setClinicalDropdownOpen(node, open) {
    if (!node) return;
    if (open) {
      $$("[data-clinical-dropdown].is-open", $("#modal-body")).forEach(other => {
        if (other !== node) setClinicalDropdownOpen(other, false);
      });
    }
    node.classList.toggle("is-open", open);
    const menu = $(".clinical-dropdown-menu", node);
    const toggle = $("[data-dropdown-toggle]", node);
    if (menu) menu.hidden = !open;
    if (toggle) toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      const rect = node.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      node.classList.toggle("opens-up", below < 285 && rect.top > 285);
      renderClinicalDropdownOptions(node);
    } else {
      node.classList.remove("opens-up");
    }
  }

  function renderClinicalDropdownOptions(node) {
    if (!node) return;
    let selected = [];
    try { selected = JSON.parse(node.dataset.selected || "[]"); } catch (_) { selected = []; }
    const hidden = $(".clinical-dropdown-value", node);
    const chips = $("[data-dropdown-chips]", node);
    const optionsBox = $(".clinical-dropdown-options", node);
    const search = $(".clinical-dropdown-search", node);
    const query = search?.value || "";
    const key = node.dataset.options;
    const options = clinicalDropdownOptions[key] || [];
    if (hidden) hidden.value = selected.join(", ");
    if (chips) {
      chips.innerHTML = selected.length
        ? selected.map(value => `<span class="clinical-dropdown-chip">${escapeHtml(value)}<button type="button" data-dropdown-remove="${escapeHtml(value)}" aria-label="Quitar ${escapeHtml(value)}">×</button></span>`).join("")
        : '<span class="clinical-dropdown-placeholder">Selecciona una o varias opciones</span>';
    }
    const q = normalizeSearch(query);
    const filtered = options.filter(value => normalizeSearch(value).includes(q));
    const exact = options.some(value => normalizeSearch(value) === q);
    const optionMarkup = filtered.map(value => {
      const active = selected.includes(value);
      return `<button type="button" class="clinical-dropdown-option${active ? " selected" : ""}" role="option" aria-selected="${active}" data-dropdown-option="${escapeHtml(value)}"><span class="clinical-option-check">${active ? "✓" : ""}</span><span>${escapeHtml(value)}</span></button>`;
    }).join("");
    const customMarkup = query.trim() && !exact && !selected.some(value => normalizeSearch(value) === q)
      ? `<button type="button" class="clinical-dropdown-option clinical-dropdown-custom" data-dropdown-custom="${escapeHtml(query.trim())}"><span class="clinical-option-check">＋</span><span>Agregar “${escapeHtml(query.trim())}”</span></button>`
      : "";
    if (optionsBox) optionsBox.innerHTML = optionMarkup + customMarkup || '<div class="clinical-dropdown-empty">No hay coincidencias. Escribe para agregar una opción personalizada.</div>';
  }

  function updateClinicalDropdown(node, value, remove = false) {
    let selected = [];
    try { selected = JSON.parse(node.dataset.selected || "[]"); } catch (_) { selected = []; }
    if (remove) selected = selected.filter(item => item !== value);
    else if (selected.includes(value)) selected = selected.filter(item => item !== value);
    else if (/^ningun[oa] referid[oa]$/i.test(value)) selected = [value];
    else selected = [...selected.filter(item => !/^ningun[oa] referid[oa]$/i.test(item)), value];
    node.dataset.selected = JSON.stringify(selected);
    renderClinicalDropdownOptions(node);
  }

  function initialiseClinicalDropdowns() {
    $$("[data-clinical-dropdown]", $("#modal-body")).forEach(node => renderClinicalDropdownOptions(node));
  }

  function renderHistoryPatientOptions(query = "") {
    const picker = $("[data-patient-picker]", $("#modal-body"));
    const optionsBox = $("#history-patient-options");
    const menu = $(".clinical-patient-menu", picker || document);
    const input = $("#history-patient-search");
    if (!picker || !optionsBox || !menu) return;
    const q = normalizeSearch(query);
    const matches = state.patients.filter(patient => {
      const searchable = [fullName(patient), patient.document_number, patient.phone, patient.email].filter(Boolean).join(" ");
      return !q || normalizeSearch(searchable).includes(q);
    }).slice(0, 60);
    optionsBox.innerHTML = matches.length ? matches.map(patient => {
      const name = fullName(patient);
      const document = patient.document_number || "Documento no registrado";
      return `<button type="button" class="clinical-patient-option" data-select-history-patient="${escapeHtml(patient.id)}"><span class="clinical-patient-option-avatar">${escapeHtml(initials(name))}</span><span class="clinical-patient-option-main"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(document)} · ${escapeHtml(patient.phone || "Sin teléfono")}</small></span><span class="clinical-patient-option-arrow">↗</span></button>`;
    }).join("") : '<div class="clinical-dropdown-empty">No encontramos pacientes con ese criterio.</div>';
    menu.hidden = false;
    input?.setAttribute("aria-expanded", "true");
  }

  function closeHistoryPatientPicker() {
    const picker = $("[data-patient-picker]", $("#modal-body"));
    if (!picker) return;
    const menu = $(".clinical-patient-menu", picker);
    const input = $("#history-patient-search");
    if (menu) menu.hidden = true;
    input?.setAttribute("aria-expanded", "false");
  }

  function selectHistoryPatient(patient) {
    if (!patient) return;
    const search = $("#history-patient-search");
    const hidden = $("#history-patient-id");
    const hint = $("#history-patient-hint");
    const summary = $("#history-patient-summary");
    if (search) search.value = `${fullName(patient)} · ${patient.document_number || "sin documento"}`;
    if (hidden) hidden.value = patient.id;
    if (hint) hint.textContent = `Paciente seleccionado: ${fullName(patient)}`;
    if (summary) {
      const birth = patient.birth_date ? new Date(`${patient.birth_date}T12:00:00`) : null;
      let age = "Edad no registrada";
      if (birth && !Number.isNaN(birth.getTime())) {
        const now = new Date(); let years = now.getFullYear() - birth.getFullYear();
        if (now.getMonth() < birth.getMonth() || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) years--;
        age = `${years} años`;
      }
      summary.innerHTML = `<div class="patient-summary-avatar">${escapeHtml(initials(fullName(patient)))}</div><div class="patient-summary-main"><strong>${escapeHtml(fullName(patient))}</strong><span>${escapeHtml(patient.document_number || "Documento no registrado")} · ${escapeHtml(age)}</span></div><div class="patient-summary-meta"><span>☎ ${escapeHtml(patient.phone || "Sin teléfono")}</span><span>✉ ${escapeHtml(patient.email || "Sin correo")}</span></div>`;
      summary.classList.add("visible");
    }
    closeHistoryPatientPicker();
  }

  function newHistoryModal(type = "adult", patientId = "") {
    state.historyType = type;
    state.pendingOdonto = []; state.selectedTooth = null;
    const initialPatient = state.patients.find(p => p.id === patientId);
    const child = type === "child";
    openModal(child?"Historia clínica infantil":"Historia clínica de adulto",child?"ODONTOPEDIATRÍA":"ODONTOLOGÍA GENERAL",`
      <form id="history-form" class="clinical-form">
        <input type="hidden" name="history_type" value="${child?"child":"adult"}">
        <div class="clinical-section"><div class="clinical-section-head"><span>01</span><div><h3>Datos del paciente</h3><p>Busca y selecciona el paciente registrado.</p></div></div>
          <div class="form-grid">
            <div class="field full"><label>Buscar paciente *</label><div class="clinical-patient-picker" data-patient-picker><div class="clinical-patient-search-control"><span>⌕</span><input id="history-patient-search" type="search" placeholder="Buscar por nombre, cédula, teléfono o correo…" autocomplete="off" aria-autocomplete="list" aria-expanded="false" required><button type="button" data-patient-picker-toggle aria-label="Mostrar pacientes" title="Mostrar pacientes"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div><div class="clinical-patient-menu" hidden><div id="history-patient-options" class="clinical-patient-options" role="listbox"></div></div></div><input type="hidden" name="patient_id" id="history-patient-id" value="${escapeHtml(patientId)}"><small id="history-patient-hint">Escribe para buscar y selecciona un paciente de la lista.</small><div id="history-patient-summary" class="patient-summary-card"></div></div>
            <div class="field"><label>Fecha de consulta *</label><input name="record_date" type="date" value="${todayISO()}" required></div>
            <div class="field"><label>Motivo de consulta *</label><input name="reason" required maxlength="500" placeholder="Motivo expresado por el paciente"></div>
          </div>
        </div>
        <div class="clinical-section"><div class="clinical-section-head"><span>02</span><div><h3>Anamnesis y antecedentes</h3><p>Busca enfermedades y medicamentos para agilizar el registro.</p></div></div>
          <div class="form-grid">
            <div class="field"><label>Enfermedades / antecedentes médicos</label>${clinicalDropdownMarkup("medical_history","diseases","Buscar enfermedad o antecedente…")}</div>
            <div class="field"><label>Medicamentos actuales</label>${clinicalDropdownMarkup("current_medications","medications","Buscar medicamento…")}</div>
            <div class="field"><label>Alergias</label>${clinicalDropdownMarkup("allergies","allergies","Buscar alergia…")}</div>
            <div class="field"><label>Hábitos relevantes</label>${clinicalDropdownMarkup("habits","habits","Buscar hábito…")}</div>
            <div class="field"><label>Signos vitales</label><input name="vital_signs" placeholder="PA, pulso, temperatura…"></div>
            <div class="field full"><label>Enfermedad actual / evolución del motivo</label><textarea name="present_illness" placeholder="Describe los síntomas y su evolución…"></textarea></div>
          </div>
        </div>
        <div class="clinical-section"><div class="clinical-section-head"><span>03</span><div><h3>Examen clínico y odontograma</h3><p>Selecciona las piezas dentales y registra cada hallazgo.</p></div></div>
          <div class="field"><label>Examen clínico general</label><textarea name="exam" placeholder="Hallazgos objetivos de la exploración extraoral e intraoral…"></textarea></div>
          ${odontogramMarkup(type)}
          <div class="clinical-generator"><div><span class="eyebrow">ASISTENTE DE REGISTRO</span><h4>Resumen de hallazgos y plan de tratamiento</h4><p>Se preparará un borrador con base en los hallazgos que registres.</p></div><button type="button" class="btn btn-primary" id="generate-clinical-summary">✦ Finalizar evaluación y generar resumen</button></div>
          <div class="form-grid clinical-generated">
            <div class="field full"><label>Resumen de hallazgos / diagnóstico (revisar)</label><textarea name="diagnosis" id="clinical-diagnosis" placeholder="Genera el borrador o escribe la impresión clínica…"></textarea></div>
            <div class="field full"><label>Plan de tratamiento propuesto (revisar)</label><textarea name="treatment_plan" id="clinical-treatment" placeholder="Se completa como borrador a partir de los hallazgos…"></textarea></div>
            <div class="field full"><label>Evolución y notas clínicas</label><textarea name="evolution" placeholder="Indicaciones de seguimiento y observaciones…"></textarea></div>
          </div>
          <div class="notice clinical-notice">El resumen y el plan son sugerencias de documentación, no sustituyen el criterio profesional. El odontólogo debe verificar, editar y aprobar el contenido antes de guardar.</div>
        </div>
        <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar historia clínica</button></div>
      </form>`);
    initialiseClinicalDropdowns();
    const search = $("#history-patient-search");
    const hidden = $("#history-patient-id");
    search?.addEventListener("input", () => {
      if (hidden) hidden.value = "";
      const summary = $("#history-patient-summary");
      if (summary) { summary.innerHTML = ""; summary.classList.remove("visible"); }
      const hint = $("#history-patient-hint");
      if (hint) hint.textContent = "Selecciona un paciente de la lista para asociar la historia.";
      renderHistoryPatientOptions(search.value);
    });
    search?.addEventListener("focus", () => renderHistoryPatientOptions(search.value));
    if (initialPatient) selectHistoryPatient(initialPatient);
  }

  function generateClinicalDraft() {
    const findings = state.pendingOdonto;
    if (!findings.length) {
      toast("Registra al menos un hallazgo en el odontograma antes de generar el borrador.", true);
      return;
    }
    const grouped = {};
    findings.forEach(item => { grouped[item.finding] = (grouped[item.finding] || []).concat(item.tooth_code); });
    const summary = Object.entries(grouped).map(([finding, teeth]) => `${finding}: piezas ${teeth.join(", ")}.`).join("\n");
    const details = findings.map(item => {
      const notes = item.notes ? ` (${item.notes})` : "";
      return `Pieza ${item.tooth_code}: ${item.finding}${item.surface?`, superficie ${item.surface}`:""}${notes}.`;
    }).join("\n");
    const plan = [];
    if (grouped.Caries) plan.push(`Valorar extensión y actividad de las lesiones en ${grouped.Caries.join(", ")}; definir manejo restaurador según examen clínico y radiográfico.`);
    if (grouped.Gingivitis || grouped["Recesión gingival"] || findings.some(x=>/Profundidad: ([4-9]|1[0-5]) mm/.test(x.notes||""))) plan.push("Completar evaluación periodontal, control de biofilm y reevaluación según los hallazgos confirmados.");
    if (grouped.Fractura) plan.push(`Evaluar integridad y pronóstico de las piezas ${grouped.Fractura.join(", ")} para definir alternativa terapéutica.`);
    if (grouped["Extracción indicada"]) plan.push(`Confirmar indicación y valorar las piezas ${grouped["Extracción indicada"].join(", ")} antes de planificar el procedimiento.`);
    if (grouped.Restauración || grouped.Corona || grouped.Endodoncia || grouped.Implante || grouped.Prótesis) plan.push("Revisar restauraciones y tratamientos previos, y establecer controles de seguimiento.");
    if (grouped.Ausente) plan.push("Documentar piezas ausentes y valorar necesidades funcionales o rehabilitadoras si corresponde.");
    if (!plan.length) plan.push("Revisar los hallazgos registrados y definir controles preventivos individualizados.");
    $("#clinical-diagnosis").value = `Resumen de hallazgos:\n${summary}\n\nDetalle por pieza:\n${details}`;
    $("#clinical-treatment").value = plan.map((item,i)=>`${i+1}. ${item}`).join("\n");
    toast("Borrador generado. Revísalo y edítalo antes de guardar.");
  }

  function refreshOdontogram() {
    const wrap = $(".odontogram-wrap");
    if (wrap) {
      const html = odontogramMarkup(state.historyType);
      const temp = document.createElement("div"); temp.innerHTML = html;
      wrap.replaceWith(temp.firstElementChild);
    }
  }

  async function saveHistory(event) {
    event.preventDefault();
    if (!requireCloud()) return;
    const form = event.target;
    const stop = showLoading(form.querySelector('button[type="submit"]'));
    const raw = Object.fromEntries(new FormData(form).entries());
    const patientId = raw.patient_id; delete raw.patient_id;
    if (!patientId) { stop(); toast("Selecciona un paciente válido de la lista.", true); return; }
    const payload = { ...raw, record_date: raw.record_date || todayISO() };
    try {
      let history;
      if (state.demo) {
        history = { ...payload, id: `demo-h-${Date.now()}`, patient_id: patientId, clinic_id: state.clinic.id, created_at: new Date().toISOString() };
        state.histories.unshift(history);
        for (const finding of state.pendingOdonto) finding.id = `demo-o-${Math.random()}`;
      } else {
        const { data, error } = await db.from("clinical_histories").insert({
          ...payload, patient_id: patientId, clinic_id: state.clinic.id, created_by: state.user.id
        }).select("*").single();
        if (error) throw error;
        history = data;
        if (state.pendingOdonto.length) {
          const entries = state.pendingOdonto.map(o=>({ ...o, clinic_id: state.clinic.id, patient_id: patientId, history_id: history.id, created_by: state.user.id }));
          const { error: odontoError } = await db.from("odontogram_entries").insert(entries);
          if (odontoError) throw odontoError;
        }
        state.histories.unshift(history);
      }
      closeModal(); renderPage("histories"); toast("Historia clínica guardada correctamente.");
    } catch (error) { toast(error.message || "No se pudo guardar la historia.", true); }
    finally { stop(); }
  }

  function medicationCard(index) {
    return `<div class="med-card"><div class="med-card-head"><strong>Medicamento ${index+1}</strong>${index>0?`<button type="button" class="text-button" data-remove-med="${index}">Quitar</button>`:""}</div>
      <div class="form-grid">
        <div class="field"><label>Medicamento *</label><input name="medication" required placeholder="Nombre indicado por el profesional"></div>
        <div class="field"><label>Concentración</label><input name="strength" placeholder="Ej. concentración / potencia"></div>
        <div class="field"><label>Presentación</label><input name="presentation" placeholder="Tableta, cápsula, solución…"></div>
        <div class="field"><label>Vía de administración</label><input name="route" placeholder="Según prescripción"></div>
        <div class="field"><label>Dosis</label><input name="dose" placeholder="Definida por el profesional"></div>
        <div class="field"><label>Frecuencia</label><input name="frequency" placeholder="Definida por el profesional"></div>
        <div class="field"><label>Duración</label><input name="duration" placeholder="Definida por el profesional"></div>
        <div class="field"><label>Cantidad</label><input name="quantity" placeholder="Cantidad total"></div>
        <div class="field full"><label>Indicaciones específicas</label><input name="instructions" placeholder="Instrucciones validadas por el profesional"></div>
      </div></div>`;
  }

  function newPrescriptionModal(patientId = "") {
    const options = state.patients.map(p=>`<option value="${p.id}" ${p.id===patientId?"selected":""}>${escapeHtml(fullName(p))} · ${escapeHtml(p.document_number||"sin documento")}</option>`).join("");
    openModal("Nueva receta odontológica","PRESCRIPCIÓN",`
      <form id="prescription-form"><div class="form-grid">
        <div class="field full"><label>Paciente *</label><select name="patient_id" required><option value="">Selecciona un paciente</option>${options}</select></div>
        <div class="field"><label>Fecha *</label><input name="prescription_date" type="date" value="${todayISO()}" required></div>
        <div class="field"><label>Diagnóstico / motivo</label><input name="diagnosis" maxlength="500"></div>
        <div class="form-section-title">Medicamentos e indicaciones</div>
        <div class="full" id="med-items">${medicationCard(0)}</div>
        <div class="full"><button type="button" class="btn btn-outline btn-small" id="add-med">＋ Añadir otro medicamento</button></div>
        <div class="field full"><label>Indicaciones generales al paciente</label><textarea name="general_instructions" id="general-instructions" placeholder="Escribe las indicaciones definidas y revisadas por el odontólogo."></textarea><small>La IA solo corrige redacción. No incluyas nombres, documentos, teléfonos ni otros datos identificables del paciente.</small></div>
        <div class="full"><button type="button" class="btn btn-quiet btn-small" id="ai-polish">✦ Mejorar redacción con IA</button><span id="ai-status" class="muted" style="font-size:10px;margin-left:8px"></span></div>
        <div class="form-section-title">Profesional responsable</div>
        <div class="field"><label>Nombre del odontólogo</label><input name="professional_name" value="${escapeHtml(state.profile?.full_name||"")}"></div>
        <div class="field"><label>Registro profesional</label><input name="license_number" value="${escapeHtml(state.profile?.license_number||"")}"></div>
      </div>
      <div class="notice" style="margin-top:15px">Verifica paciente, medicamento, concentración, dosis, vía, frecuencia, duración y demás indicaciones antes de firmar o entregar la receta. Este sistema no prescribe ni valida tratamientos.</div>
      <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar receta</button></div></form>`);
  }

  async function polishText() {
    const text = $("#general-instructions")?.value.trim();
    if (!text) { toast("Escribe primero las indicaciones que deseas corregir.", true); return; }
    if (state.demo) { toast("La IA no está habilitada en la demostración.", true); return; }
    if (!CONFIG.aiEnabled) { toast("La asistencia de IA está desactivada en la configuración.", true); return; }
    const button = $("#ai-polish"), status = $("#ai-status");
    button.disabled = true; status.textContent = "Revisando redacción…";
    try {
      const { data, error } = await db.functions.invoke("ai-rewrite", { body: { text } });
      if (error) throw error;
      if (!data?.text) throw new Error("La IA no devolvió texto.");
      $("#general-instructions").value = data.text;
      status.textContent = "Texto revisado. Verifica que conserve exactamente tus indicaciones.";
    } catch (error) {
      status.textContent = "";
      toast(error.message || "No se pudo conectar con la IA.", true);
    } finally { button.disabled = false; }
  }

  async function savePrescription(event) {
    event.preventDefault();
    if (!requireCloud()) return;
    const form = event.target;
    const stop = showLoading(form.querySelector('button[type="submit"]'));
    const formData = new FormData(form);
    const raw = Object.fromEntries(formData.entries());
    const patientId = raw.patient_id;
    const itemCards = $$(".med-card", form);
    const items = itemCards.map(card => {
      const obj = Object.fromEntries(new FormDataFromControls(card).entries());
      return Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,v===""?null:v]));
    });
    delete raw.patient_id;
    const base = {
      clinic_id: state.clinic.id, patient_id: patientId, doctor_id: state.demo?"demo-user":state.user.id,
      prescription_date: raw.prescription_date || todayISO(), diagnosis: raw.diagnosis || null,
      general_instructions: raw.general_instructions || null,
      professional_name: raw.professional_name || null, license_number: raw.license_number || null
    };
    try {
      let prescription;
      if (state.demo) {
        prescription = { ...base, id: `demo-rx-${Date.now()}`, created_at: new Date().toISOString() };
        state.prescriptions.unshift(prescription);
        items.forEach(i=>state.prescriptionItems.push({ ...i, id:`demo-item-${Math.random()}`, prescription_id:prescription.id }));
      } else {
        const { data, error } = await db.from("prescriptions").insert(base).select("*").single();
        if (error) throw error;
        prescription = data;
        const payload = items.map(item=>({ ...item, clinic_id: state.clinic.id, prescription_id: prescription.id }));
        const { error: itemError } = await db.from("prescription_items").insert(payload);
        if (itemError) throw itemError;
        state.prescriptions.unshift(prescription);
        state.prescriptionItems.push(...payload.map((i,index)=>({ ...i, id:`pending-${index}`, prescription_id:prescription.id })));
      }
      closeModal(); renderPage("prescriptions"); toast("Receta guardada. Puedes imprimirla desde la lista.");
    } catch (error) { toast(error.message || "No se pudo guardar la receta.", true); }
    finally { stop(); }
  }

  // Small FormData-compatible helper for one medication card.
  function FormDataFromControls(container) {
    const data = new FormData();
    $$("input,select,textarea", container).forEach(input => data.append(input.name, input.value));
    return data;
  }

  function printPrescription(id) {
    const rx = state.prescriptions.find(r=>r.id===id);
    if (!rx) return;
    const patient = state.patients.find(p=>p.id===rx.patient_id) || {};
    const items = state.prescriptionItems.filter(i=>i.prescription_id===id);
    const documentHtml = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Receta odontológica</title><style>
      body{font-family:Arial,sans-serif;color:#172b3b;margin:0;padding:35px}.sheet{max-width:760px;margin:auto}.brand{color:#176eae;font-weight:bold;font-size:13px;letter-spacing:1px}.rule{border:0;border-top:2px solid #176eae;margin:15px 0 24px}h1{font-size:22px;margin:0 0 20px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px}.box{border:1px solid #ccd7df;padding:10px;font-size:12px}.box b{display:block;font-size:10px;color:#6c7e8b;margin-bottom:5px}.med{border:1px solid #ccd7df;padding:14px;margin:10px 0;font-size:12px}.med h3{margin:0 0 8px;font-size:14px}.muted{color:#617383;font-size:11px;line-height:1.5}.sign{margin-top:70px;width:270px;border-top:1px solid #333;padding-top:8px;font-size:11px}@media print{body{padding:0}.sheet{max-width:none}}</style></head><body><main class="sheet">
      <div class="brand">✚ ODONTOCLOUD · ${escapeHtml(state.clinic?.name||"CONSULTORIO")}</div><hr class="rule"><h1>RECETA ODONTOLÓGICA</h1>
      <div class="grid"><div class="box"><b>PACIENTE</b>${escapeHtml(fullName(patient))}</div><div class="box"><b>DOCUMENTO</b>${escapeHtml(patient.document_number||"—")}</div><div class="box"><b>FECHA</b>${fmtDate(rx.prescription_date)}</div><div class="box"><b>DIAGNÓSTICO / MOTIVO</b>${escapeHtml(rx.diagnosis||"—")}</div></div>
      <h3 style="font-size:13px">Prescripción</h3>${items.map(i=>`<section class="med"><h3>${escapeHtml(i.medication||"")}</h3><div>${escapeHtml(i.strength||"")} ${escapeHtml(i.presentation||"")}</div><p>Dosis: ${escapeHtml(i.dose||"—")} · Frecuencia: ${escapeHtml(i.frequency||"—")} · Duración: ${escapeHtml(i.duration||"—")}</p><p>Vía: ${escapeHtml(i.route||"—")} · Cantidad: ${escapeHtml(i.quantity||"—")}</p><p class="muted">${escapeHtml(i.instructions||"")}</p></section>`).join("")}
      <h3 style="font-size:13px">Indicaciones generales</h3><p class="muted">${escapeHtml(rx.general_instructions||"—").replace(/\n/g,"<br>")}</p>
      <div class="sign"><b>${escapeHtml(rx.professional_name||"Odontólogo responsable")}</b><br>Registro profesional: ${escapeHtml(rx.license_number||"—")}</div>
      <p class="muted" style="margin-top:30px">Documento generado para revisión, firma y validación del profesional tratante.</p></main><script>window.onload=()=>window.print();</script></body></html>`;
    const win = window.open("", "_blank", "width=850,height=900");
    if (!win) { toast("Permite las ventanas emergentes para imprimir.", true); return; }
    win.document.open(); win.document.write(documentHtml); win.document.close();
  }

  async function inviteMemberModal() {
    openModal("Invitar miembro","ACCESO AL EQUIPO",`
      <form id="invite-form"><div class="form-grid">
        <div class="field full"><label>Correo electrónico *</label><input name="email" type="email" required placeholder="profesional@clinica.com"></div>
        <div class="field full"><label>Rol</label><select name="role"><option value="dentist">Odontólogo</option><option value="assistant">Asistente</option><option value="admin">Administrador</option></select></div>
      </div>
      <div class="notice" style="margin-top:15px">Se enviará una invitación de acceso al correo indicado. El usuario tendrá su propia contraseña. Los miembros autorizados podrán consultar los registros de esta clínica.</div>
      <div class="form-actions"><button type="button" class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Enviar invitación</button></div></form>`);
  }

  async function sendInvite(event) {
    event.preventDefault();
    if (state.demo) { toast("La invitación de usuarios funciona al conectar Supabase.", true); return; }
    if (!["owner","admin"].includes(state.role)) { toast("No tienes permisos para invitar usuarios.", true); return; }
    const form = event.target, values = Object.fromEntries(new FormData(form).entries());
    const stop = showLoading(form.querySelector('button[type="submit"]'),"Enviando…");
    try {
      const { data, error } = await db.functions.invoke("admin-invite", { body: { clinic_id: state.clinic.id, email: values.email, role: values.role } });
      if (error) throw error;
      closeModal(); toast(data?.message || "Invitación enviada.");
      await loadData(); renderPage("team");
    } catch (error) { toast(error.message || "No se pudo enviar la invitación.", true); }
    finally { stop(); }
  }

  async function handleAction(action, id) {
    if (action === "new-patient") return newPatientModal();
    if (action === "new-history") return state.patients.length ? renderPage("histories") : toast("Registra primero un paciente.", true);
    if (action === "new-prescription") return state.patients.length ? newPrescriptionModal() : toast("Registra primero un paciente.", true);
    if (action === "invite-member") return inviteMemberModal();
    if (action === "close-modal") return closeModal();
    if (action === "history-for-patient") { closeModal(); return newHistoryModal("adult", id); }
    if (action === "prescription-for-patient") { closeModal(); return newPrescriptionModal(id); }
  }

  document.addEventListener("click", event => {
    const patientPickerToggle = event.target.closest("[data-patient-picker-toggle]");
    if (patientPickerToggle) {
      const menu = $(".clinical-patient-menu", patientPickerToggle.closest("[data-patient-picker]"));
      if (menu?.hidden) renderHistoryPatientOptions($("#history-patient-search")?.value || "");
      else closeHistoryPatientPicker();
      return;
    }
    const patientPickerOption = event.target.closest("[data-select-history-patient]");
    if (patientPickerOption) {
      const patient = state.patients.find(item => item.id === patientPickerOption.dataset.selectHistoryPatient);
      selectHistoryPatient(patient);
      return;
    }
    if (!event.target.closest("[data-patient-picker]")) closeHistoryPatientPicker();
    const dropdownToggle = event.target.closest("[data-dropdown-toggle]");
    if (dropdownToggle) {
      const node = dropdownToggle.closest("[data-clinical-dropdown]");
      setClinicalDropdownOpen(node, !node.classList.contains("is-open"));
      return;
    }
    const dropdownRemove = event.target.closest("[data-dropdown-remove]");
    if (dropdownRemove) {
      event.stopPropagation();
      const node = dropdownRemove.closest("[data-clinical-dropdown]");
      updateClinicalDropdown(node, dropdownRemove.dataset.dropdownRemove, true);
      return;
    }
    const dropdownOption = event.target.closest("[data-dropdown-option]");
    const dropdownCustom = event.target.closest("[data-dropdown-custom]");
    if (dropdownOption || dropdownCustom) {
      const button = dropdownOption || dropdownCustom;
      const node = button.closest("[data-clinical-dropdown]");
      const value = dropdownOption ? dropdownOption.dataset.dropdownOption : dropdownCustom.dataset.dropdownCustom;
      updateClinicalDropdown(node, value);
      const search = $(".clinical-dropdown-search", node);
      if (dropdownCustom && search) search.value = "";
      renderClinicalDropdownOptions(node);
      setClinicalDropdownOpen(node, true);
      search?.focus({ preventScroll: true });
      return;
    }
    if (!event.target.closest("[data-clinical-dropdown]")) {
      $$("[data-clinical-dropdown].is-open", $("#modal-body")).forEach(node => setClinicalDropdownOpen(node, false));
    }
    const pageButton = event.target.closest("[data-page]");
    if (pageButton) {
      renderPage(pageButton.dataset.page);
      $("#sidebar").classList.remove("open");
      return;
    }
    const actionButton = event.target.closest("[data-action]");
    if (actionButton) { handleAction(actionButton.dataset.action, actionButton.dataset.id); return; }
    const historyTypeButton = event.target.closest("[data-history-type]");
    if (historyTypeButton) { newHistoryModal(historyTypeButton.dataset.historyType); return; }
    const removeTooth = event.target.closest("[data-remove-tooth]");
    if (removeTooth) { state.pendingOdonto = state.pendingOdonto.filter(o=>o.tooth_code!==removeTooth.dataset.removeTooth); refreshOdontogram(); return; }
    const patientButton = event.target.closest("[data-patient-id]");
    if (patientButton) { openPatientDetail(patientButton.dataset.patientId); return; }
    const printButton = event.target.closest("[data-print-rx]");
    if (printButton) { printPrescription(printButton.dataset.printRx); return; }
    const tooth = event.target.closest("[data-tooth]");
    if (tooth) { state.selectedTooth = tooth.dataset.tooth; refreshOdontogram(); return; }
    const removeMed = event.target.closest("[data-remove-med]");
    if (removeMed) {
      const cards = $$(".med-card", $("#med-items")); cards[Number(removeMed.dataset.removeMed)]?.remove();
      $$(".med-card", $("#med-items")).forEach((card,index)=>{
        const title = $(".med-card-head strong",card); if (title) title.textContent = `Medicamento ${index+1}`;
      });
      return;
    }
  });

  document.addEventListener("click", event => {
    if (event.target.id === "add-tooth-finding") {
      if (!state.selectedTooth) return;
      const finding = $("#tooth-finding").value;
      const surface = $("#tooth-surface").value;
      const notes = $("#tooth-notes").value.trim();
      const metrics = [
        $("#tooth-depth").value ? `Profundidad: ${$("#tooth-depth").value} mm` : "",
        $("#tooth-recession").value ? `Recesión: ${$("#tooth-recession").value} mm` : "",
        `Movilidad: ${$("#tooth-mobility").value}`,
        `Sangrado: ${$("#tooth-bleeding").value}`,
        `Placa: ${$("#tooth-plaque").value}`,
        `Cálculo: ${$("#tooth-calculus").value}`,
        notes
      ].filter(Boolean).join("; ");
      state.pendingOdonto = state.pendingOdonto.filter(o=>o.tooth_code!==state.selectedTooth);
      state.pendingOdonto.push({ tooth_code:state.selectedTooth, finding, surface:surface||null, notes:metrics||null });
      state.selectedTooth = null; refreshOdontogram();
    }
    if (event.target.id === "generate-clinical-summary") generateClinicalDraft();
    if (event.target.id === "add-med") {
      const target = $("#med-items");
      target.insertAdjacentHTML("beforeend", medicationCard($$(".med-card",target).length));
    }
    if (event.target.id === "ai-polish") polishText();
  });

  document.addEventListener("input", event => {
    if (event.target.matches(".clinical-dropdown-search")) {
      const node = event.target.closest("[data-clinical-dropdown]");
      setClinicalDropdownOpen(node, true);
      renderClinicalDropdownOptions(node);
    }
  });

  document.addEventListener("focusin", event => {
    if (event.target.matches(".clinical-dropdown-search")) {
      const node = event.target.closest("[data-clinical-dropdown]");
      setClinicalDropdownOpen(node, true);
    }
  });

  document.addEventListener("submit", event => {
    if (event.target.id === "patient-form") savePatient(event);
    if (event.target.id === "history-form") saveHistory(event);
    if (event.target.id === "prescription-form") savePrescription(event);
    if (event.target.id === "invite-form") sendInvite(event);
  });

  $("#auth-form").addEventListener("submit", handleAuthSubmit);
  $("#toggle-password").addEventListener("click", () => {
    const input = $("#auth-password");
    const button = $("#toggle-password");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.setAttribute("aria-label", show ? "Ocultar contraseña" : "Mostrar contraseña");
    button.setAttribute("title", show ? "Ocultar contraseña" : "Mostrar contraseña");
    button.setAttribute("aria-pressed", String(show));
    button.innerHTML = show
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M10.6 10.7a2 2 0 0 0 2.7 2.7M9.9 5.2A10.8 10.8 0 0 1 12 5c6.1 0 9.5 7 9.5 7a15.2 15.2 0 0 1-3.2 3.8M6.2 6.2C3.8 7.8 2.5 12 2.5 12s3.4 7 9.5 7a10 10 0 0 0 3-.5"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/></svg>';
  });
  $("#auth-switch").addEventListener("click", () => setAuthMode($("#auth-form").dataset.mode !== "signup"));
  $("#demo-button").addEventListener("click", showDemo);
  $("#clinic-form").addEventListener("submit", createClinic);
  $("#gate-logout").addEventListener("click", logout);
  $("#logout-button").addEventListener("click", logout);
  $("#modal-close").addEventListener("click", closeModal);
  $("#mobile-menu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));

  async function init() {
    setAuthMode(false);
    if (!hasCloudConfig) {
      $("#config-warning").textContent = "Modo nube aún sin configurar. Puedes explorar la demostración con datos ficticios; sigue README.md para conectar Supabase.";
      $("#cloud-status")?.classList.add("demo");
      return;
    }
    try {
      const { data: { session } } = await db.auth.getSession();
      if (session?.user) { state.user = session.user; await afterLogin(); }
      db.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT") showAuth();
      });
    } catch (error) { toast(error.message || "No se pudo inicializar la sesión.", true); }
  }

  init();
})();
