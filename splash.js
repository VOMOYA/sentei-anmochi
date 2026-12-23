/* 立ち上げ画面（近江綴園のロゴ）。2026-12-24。剪定あんもっち・見立て帳で同じもの
   - 1回の起動（タブ・アプリのセッション）につき1回だけ出す。触ればすぐ閉じる
   - JSが止まっても splash.css の animation（3秒後に消える）で必ず消える */
(function () {
  var KEY = 'oomiSplashShown';
  var root = document.documentElement;
  var seen = false;
  try { seen = sessionStorage.getItem(KEY) === '1'; } catch (e) {}
  if (seen) { root.classList.add('sp-skip'); return; }
  root.classList.add('sp-on');
  setTimeout(function () { root.classList.remove('sp-on'); }, 4000); // 何があってもスクロールは戻す
  try { sessionStorage.setItem(KEY, '1'); } catch (e) {}

  document.addEventListener('DOMContentLoaded', function () {
    var el = document.getElementById('splash');
    if (!el) { root.classList.remove('sp-on'); return; }
    var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var done = false;
    function hide() {
      if (done) return;
      done = true;
      el.classList.add('sp-out');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        root.classList.remove('sp-on');
      }, 650);
    }
    var timer = setTimeout(hide, reduce ? 900 : 2500);
    el.addEventListener('click', function () { clearTimeout(timer); hide(); });
  });
})();
