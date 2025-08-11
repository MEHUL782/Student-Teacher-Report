/* app.js
   Modular functions for registration, login, appointment booking, messaging.
   This uses Firebase Web SDK (v9 modular). Add the SDK scripts in your project or use bundler.
*/

/* Minimal import-free approach: we'll initialize firebase via CDN in production.
   For this code to run you must include Firebase SDK script tags in your HTML OR bundle with npm.
*/

(async function(){
  // Basic defensive check: firebaseConfig must be set
  if (typeof firebaseConfig === 'undefined') {
    console.error('firebaseConfig not found. Fill js/firebase-config.js with your Firebase config.');
    return;
  }

  // Initialize firebase (CDN / global namespace assumed)
  try {
    if (!firebase.apps?.length) {
      firebase.initializeApp(firebaseConfig);
    }
    window.auth = firebase.auth();
    window.db = firebase.firestore();
  } catch (err) {
    console.error('Firebase init error', err);
    return;
  }

  // Helper: log action (optionally send to Java backend)
  async function logAction(userId, role, action, details = {}) {
    const log = {
      userId: userId || 'anon',
      role: role || 'unknown',
      action,
      details,
      ts: firebase.firestore.FieldValue.serverTimestamp()
    };
    try {
      await db.collection('logs').add(log);
    } catch (e) {
      console.warn('Failed to write log to Firestore', e);
      // fallback: send to Java backend (if deployed)
      try {
        await fetch('/log', {
          method: 'POST',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify(log)
        });
      } catch(e2){}
    }
  }

  // Register user
  window.registerUser = async function(e){
    if (e) e.preventDefault();
    const name = (document.getElementById('name')||{}).value;
    const email = (document.getElementById('email')||{}).value;
    const password = (document.getElementById('password')||{}).value;
    const role = (document.getElementById('role')||{}).value;

    try {
      const cred = await auth.createUserWithEmailAndPassword(email, password);
      const uid = cred.user.uid;
      const profile = { uid, name, email, role, createdAt: firebase.firestore.FieldValue.serverTimestamp() };

      if (role === 'teacher') {
        profile.department = (document.getElementById('dept')||{}).value || '';
        profile.subject = (document.getElementById('subject')||{}).value || '';
        profile.approved = false; // admin must approve
      } else {
        profile.approved = true;
      }

      await db.collection('users').doc(uid).set(profile);
      await logAction(uid, role, 'register', { name, email, role });

      alert('Registration successful. Wait for approval if you registered as a teacher.');
      window.location.href = 'login.html';
    } catch (err) {
      console.error(err);
      alert('Register error: ' + err.message);
    }
  };

  // Login
  window.loginUser = async function(e){
    if (e) e.preventDefault();
    const email = (document.getElementById('loginEmail')||{}).value;
    const password = (document.getElementById('loginPassword')||{}).value;
    try {
      const cred = await auth.signInWithEmailAndPassword(email, password);
      const uid = cred.user.uid;
      const userDoc = await db.collection('users').doc(uid).get();
      const data = userDoc.data() || {};
      if (data.role === 'teacher' && !data.approved) {
        alert('Your teacher registration is pending approval by admin.');
        auth.signOut();
        return;
      }
      await logAction(uid, data.role, 'login');
      // redirect by role
      if (data.role === 'student') window.location.href = 'dashboard_student.html';
      else if (data.role === 'teacher') window.location.href = 'dashboard_teacher.html';
      else if (data.role === 'admin') window.location.href = 'dashboard_admin.html';
      else window.location.href = 'index.html';
    } catch (err) {
      console.error(err);
      alert('Login error: ' + err.message);
    }
  };

  // Logout helper used by dashboards
  window.setupLogout = function(){
    const btn = document.getElementById('logoutBtn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      const u = auth.currentUser;
      await logAction(u?.uid, 'unknown', 'logout');
      await auth.signOut();
      window.location.href = 'index.html';
    });
  };

  // Search teachers (student page)
  window.searchTeachers = async function(){
    const q = (document.getElementById('searchTeacher')||{}).value || '';
    const list = document.getElementById('teacherList');
    list.innerHTML = 'Loading...';
    let snapshot;
    try {
      snapshot = await db.collection('users')
        .where('role','==','teacher')
        .where('approved','==',true)
        .get();
    } catch (err) {
      console.error(err);
      list.innerHTML = 'Error loading teachers';
      return;
    }
    const results = [];
    snapshot.forEach(doc => {
      const data = doc.data();
      if (!q || (data.name + ' ' + data.department + ' ' + (data.subject||'')).toLowerCase().includes(q.toLowerCase()))
        results.push(data);
    });

    if (results.length === 0) list.innerHTML = '<p>No teachers found</p>';
    else {
      list.innerHTML = '';
      results.forEach(t => {
        const el = document.createElement('div');
        el.className = 'card';
        el.innerHTML = `<strong>${t.name}</strong> <div>${t.department || ''} - ${t.subject || ''}</div>
          <div style="margin-top:.6rem">
            <button class="btn" onclick='startBooking("${t.uid}")'>Book Appointment</button>
            <button class="btn btn-outline" onclick='startMessage("${t.email}")'>Message</button>
          </div>`;
        list.appendChild(el);
      });
    }
  };

  // Book appointment flow (student)
  window.startBooking = async function(teacherUid){
    const date = prompt('Enter appointment date/time (e.g. 2025-08-15 14:00):');
    const purpose = prompt('Purpose of appointment:');
    if (!date || !purpose) return alert('Cancelled.');
    const user = auth.currentUser;
    if (!user) return alert('Login required');
    const appt = {
      studentUid: user.uid,
      teacherUid,
      date,
      purpose,
      status: 'requested',
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    await db.collection('appointments').add(appt);
    await logAction(user.uid, 'student', 'book_appointment', { teacherUid, date, purpose });
    alert('Appointment requested. Teacher will approve or cancel.');
  };

  // Teachers view appointments
  window.fetchIncomingAppointments = async function(renderContainerId = 'incomingAppointments'){
    const container = document.getElementById(renderContainerId);
    container.innerHTML = 'Loading...';
    const u = auth.currentUser; if (!u) return;
    const snap = await db.collection('appointments').where('teacherUid','==',u.uid).get();
    container.innerHTML = '';
    snap.forEach(doc => {
      const a = doc.data();
      const card = document.createElement('div'); card.className = 'card';
      card.innerHTML = `<div><strong>From:</strong> ${a.studentUid}</div>
        <div><strong>Date:</strong> ${a.date}</div>
        <div><strong>Purpose:</strong> ${a.purpose}</div>
        <div style="margin-top:.6rem">
          <button class="btn" onclick='updateAppointment("${doc.id}","approved")'>Approve</button>
          <button class="btn btn-outline" onclick='updateAppointment("${doc.id}","cancelled")'>Cancel</button>
        </div>`;
      container.appendChild(card);
    });
  };

  window.updateAppointment = async function(apptId, newStatus){
    await db.collection('appointments').doc(apptId).update({ status: newStatus });
    await logAction(auth.currentUser.uid, 'teacher', 'update_appointment', { apptId, newStatus });
    alert('Updated.');
    // refresh view
    if (document.getElementById('incomingAppointments')) fetchIncomingAppointments('incomingAppointments');
    if (document.getElementById('myAppointments')) fetchMyAppointments('myAppointments');
  };

  // student: fetch my appointments
  window.fetchMyAppointments = async function(containerId = 'myAppointments'){
    const container = document.getElementById(containerId);
    if (!container) return;
    const u = auth.currentUser; if (!u) return;
    const snap = await db.collection('appointments').where('studentUid','==',u.uid).get();
    container.innerHTML = '';
    snap.forEach(doc => {
      const a = doc.data();
      const el = document.createElement('div'); el.className = 'card';
      el.innerHTML = `<div><strong>Teacher:</strong> ${a.teacherUid}</div>
        <div><strong>Date:</strong> ${a.date}</div>
        <div><strong>Status:</strong> ${a.status}</div>`;
      container.appendChild(el);
    });
  };

  // Messaging
  window.sendMessage = async function(toEmail, text){
    const u = auth.currentUser;
    if (!u) return alert('Login required');
    // find recipient by email
    const snap = await db.collection('users').where('email','==',toEmail).limit(1).get();
    if (snap.empty) return alert('Recipient not found');
    const toDoc = snap.docs[0].data();
    const msg = {
      from: u.uid,
      to: toDoc.uid,
      text,
      ts: firebase.firestore.FieldValue.serverTimestamp()
    };
    await db.collection('messages').add(msg);
    await logAction(u.uid, 'student', 'send_message', { to: toDoc.uid });
    alert('Message sent.');
  };

  // Admin: fetch pending teachers
  window.fetchPendingTeachers = async function(){
    const container = document.getElementById('pendingTeachers');
    if (!container) return;
    const snap = await db.collection('users').where('role','==','teacher').where('approved','==',false).get();
    container.innerHTML = '';
    snap.forEach(doc => {
      const t = doc.data();
      const div = document.createElement('div'); div.className = 'card';
      div.innerHTML = `<strong>${t.name}</strong> <div>${t.department} - ${t.subject}</div>
        <div style="margin-top:.6rem">
          <button class="btn" onclick='approveTeacher("${doc.id}")'>Approve</button>
          <button class="btn btn-outline" onclick='deleteTeacher("${doc.id}")'>Delete</button>
        </div>`;
      container.appendChild(div);
    });
  };

  window.approveTeacher = async function(docId){
    await db.collection('users').doc(docId).update({ approved: true });
    await logAction(auth.currentUser?.uid, 'admin', 'approve_teacher', { docId });
    fetchPendingTeachers();
    alert('Approved.');
  };

  window.deleteTeacher = async function(docId){
    await db.collection('users').doc(docId).delete();
    await logAction(auth.currentUser?.uid, 'admin', 'delete_teacher', { docId });
    fetchPendingTeachers();
    alert('Deleted.');
  };

  // Utilities: bind forms from pages if present
  document.getElementById('registerForm')?.addEventListener('submit', registerUser);
  document.getElementById('loginForm')?.addEventListener('submit', loginUser);
  document.getElementById('messageForm')?.addEventListener('submit', async function(e){
    e.preventDefault();
    const to = document.getElementById('msgTo').value;
    const text = document.getElementById('msgText').value;
    await sendMessage(to, text);
    this.reset();
  });

  // page-specific onload actions
  document.addEventListener('DOMContentLoaded', async () => {
    setupLogout();
    if (document.getElementById('searchTeacher')) {
      document.getElementById('searchTeacher').addEventListener('input', searchTeachers);
      await searchTeachers();
    }
    if (document.getElementById('incomingAppointments')) await fetchIncomingAppointments();
    if (document.getElementById('myAppointments')) await fetchMyAppointments();
    if (document.getElementById('pendingTeachers')) await fetchPendingTeachers();

    // show basic user info if needed
    auth.onAuthStateChanged(user => {
      // can be expanded for UI personalization
    });
  });

})();
