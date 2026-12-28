import { motionLabels, topicNames } from "./motionLabels";
import { computed, locale, localeSettings, reduceMotion, setColorScheme, setTheme, signal } from "nsh";
import { setLocale } from "nsh/i18n";
import { Library } from "wallpaper-native";

export interface Preferences {
  language: string;
  ui_font_size?: number;
  smooth_wheel?: boolean;
  show_fps?: boolean;
  photo_motion?: "full" | "system" | "off";
  auto_update_enabled?: boolean;
  theme_preference: "system" | "light" | "dark";
  download_dir: string | null;
  download_resolution: string;
  download_filename?: string;
  wallpaper_target: { type: string; monitor_id?: string };
  startup_enabled: boolean;
  background_resident_enabled: boolean;
  auto_wallpaper_enabled: boolean;
  auto_wallpaper_source: string;
  auto_wallpaper_hour: number;
  auto_wallpaper_minute: number;
  auto_wallpaper_exit_after_done: boolean;
  last_auto_wallpaper_date?: string | null;
  last_daily_wallpaper_completion?: string | null;
  periodic_task_enabled: boolean;
  periodic_interval_minutes: number;
  periodic_daily_first_latest: boolean;
  periodic_wallpaper_source: string;
}

export const preferences = signal<Preferences | null>(null);
export const smoothWheel = () => preferences()?.smooth_wheel ?? true;
export function photoMotion() {
  const preference = preferences()?.photo_motion ?? "system";
  return preference === "system" ? (reduceMotion() ? "reduced" : "full") : preference;
}
export const uiFontSize = signal(12);
const notice = signal<string | { label: string }>("");
export function status() {
  const value = notice();
  return typeof value === "string" ? value : t(value.label);
}
export const isError = signal(false);
export const retryNotice = signal<(() => void) | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function expireNotice(delay: number) {
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.set("");
    retryNotice.set(null);
    isError.set(false);
  }, delay);
}
export function notify(message: string) {
  expireNotice(4000);
  retryNotice.set(null);
  isError.set(false);
  notice.set(message);
}
export function reportError(error: unknown, retry?: () => void, summary?: string) {
  expireNotice(12000);
  retryNotice.set(retry ?? null);
  isError.set(true);
  const reason = error instanceof Error ? error.message : String(error);
  notice.set(summary ? { label: summary } : reason.replace(/^(?:Error:\s*)+/, "").trim() || t("Failed"));
  void Promise.resolve(Library.logError(reason)).catch(() => {});
}
export const applied = signal(false);
export const canApply = signal(false);
export const canSetLockScreen = signal(false);
const keys =
  "Home|Settings|Wallpaper library|Downloaded wallpapers|Favorites|Download center|Archive|Navigation|Appearance|Language|Follow system|Light|Dark|System|Default|Original|Wallpaper download folder|Choose and save|Open folder|Global resolution|Multi-monitor wallpaper|Sync all displays|No display detected|Automatic wallpaper|Startup|Run in background / show tray icon|Change wallpaper daily|Exit after automatic wallpaper|Wallpaper source|Latest daily wallpaper|Random from all history|Random from favorites|Execution time|Change once now|Enable periodic task scheduler|Use latest Bing wallpaper for the first run each day|Later wallpaper source|Repeat interval|Periodic interval range hint|Maintenance|Clear wallpaper cache|Check for updates|View release notes|About|Version|Copyright|Project home|Download|Set as wallpaper|Preview|Favorite|Cancel favorite|Refresh|Loading wallpaper list...|No favorite wallpapers yet|No downloaded wallpapers yet|Delete selected|Delete|Select all|Clear selection|Refresh wallpaper list|Back to top|Download by date range|Download date range|All history|Current month|Select a date range|Download progress|Failed|Skipped|Update now|Already up to date|Update available|Later|Open main window|Exit|Exit application|Minimize to tray|Exit app prompt".split(
    "|",
  );
keys.push("Speed", "Remaining");
export const monthNames = "January February March April May June July August September October November December".split(" ");
const extras: Record<string, string[]> = {
  ...motionLabels,
  "Search wallpapers": ["搜索壁纸", "壁紙を検索", "배경 화면 검색", "Поиск обоев", "Rechercher un fond d’écran"],
  "Title, place or date": ["标题、地点或日期", "タイトル、場所、日付", "제목, 장소 또는 날짜", "Название, место или дата", "Titre, lieu ou date"],
  "File name": ["文件名", "ファイル名", "파일 이름", "Имя файла", "Nom du fichier"],
  "Bing and Spotlight": ["必应与聚焦", "Bing とスポットライト", "Bing 및 추천", "Bing и «Интересное»", "Bing et À la une"],
  "Search both galleries": ["同时搜索必应与聚焦", "両方のギャラリーを検索", "두 갤러리 모두 검색", "Искать в обеих галереях", "Rechercher dans les deux galeries"],
  "Clear search": ["清空搜索", "検索をクリア", "검색어 지우기", "Очистить поиск", "Effacer la recherche"],
  "Close search": ["关闭搜索", "検索を閉じる", "검색 닫기", "Закрыть поиск", "Fermer la recherche"],
  "No matching wallpapers": ["没有匹配的壁纸", "一致する壁紙がありません", "일치하는 배경 화면이 없습니다", "Обои не найдены", "Aucun fond d’écran trouvé"],
  "Bing wallpapers": ["必应壁纸", "Bing 壁紙", "Bing 배경 화면", "Обои Bing", "Fonds Bing"],
  "Spotlight wallpapers": ["聚焦壁纸", "スポットライトの壁紙", "추천 배경 화면", "Обои Spotlight", "Fonds d’écran à la une"],
  "First seen": ["首次收录", "初回収録", "처음 수록", "Впервые добавлено", "Premier ajout"],
  "Archive file date": ["归档文件日期", "アーカイブ内のファイル日付", "보관 파일 날짜", "Дата файла в архиве", "Date du fichier dans l’archive"],
  "Collection date": ["合集日期", "コレクションの日付", "모음 날짜", "Дата коллекции", "Date de la collection"],
  "Archive date": ["归档日期", "アーカイブ日", "기록 날짜", "Дата архива", "Date d’archivage"],
  "Archive source": ["查看历史来源", "収録元を開く", "기록 출처 열기", "Источник архива", "Source de l’archive"],
  "Set as lock screen": ["设为锁屏壁纸", "ロック画面に設定", "잠금 화면으로 설정", "На экран блокировки", "Définir comme écran de verrouillage"],
  "Lock screen updated": ["已设置锁屏壁纸", "ロック画面を更新しました", "잠금 화면을 변경했습니다", "Экран блокировки обновлён", "Écran de verrouillage mis à jour"],
  Hour: ["时", "時", "시", "Часы", "Heures"],
  Minute: ["分", "分", "분", "Минуты", "Minutes"],
  "Photo transitions": ["图片动效", "写真のアニメーション", "사진 전환 효과", "Анимация фотографий", "Transitions des photos"],
  "Enabled": ["开启", "オン", "켜짐", "Включено", "Activées"],
  "Disabled": ["关闭", "オフ", "꺼짐", "Выключено", "Désactivées"],
  Sun: ["日", "日", "일", "Вс", "dim."],
  Mon: ["一", "月", "월", "Пн", "lun."],
  Tue: ["二", "火", "화", "Вт", "mar."],
  Wed: ["三", "水", "수", "Ср", "mer."],
  Thu: ["四", "木", "목", "Чт", "jeu."],
  Fri: ["五", "金", "금", "Пт", "ven."],
  Sat: ["六", "土", "토", "Сб", "sam."],
  "Previous page": ["上一页", "前のページ", "이전 페이지", "Предыдущая страница", "Page précédente"],
  "Next page": ["下一页", "次のページ", "다음 페이지", "Следующая страница", "Page suivante"],
  "Show FPS": ["显示 FPS", "FPS を表示", "FPS 표시", "Показывать FPS", "Afficher les FPS"],
  "Smooth mouse wheel": [
    "平滑滚轮",
    "ホイールを滑らかに",
    "부드러운 휠 스크롤",
    "Плавная прокрутка колеса",
    "Défilement fluide à la molette",
  ],
  "Quit wallpaper library?": ["退出壁纸库？", "壁紙ライブラリを終了しますか？", "배경 화면 라이브러리를 종료할까요?", "Выйти из библиотеки обоев?", "Quitter la photothèque ?"],
  "Show/hide sidebar": ["显示/隐藏侧边栏", "サイドバーの表示/非表示", "사이드바 표시/숨기기", "Показать/скрыть боковую панель", "Afficher/masquer la barre latérale"],
  "Automatic updates": ["自动下载更新", "更新を自動ダウンロード", "업데이트 자동 다운로드", "Автозагрузка обновлений", "Télécharger les mises à jour"],
  "Restart to update": ["重启以更新", "再起動して更新", "다시 시작하여 업데이트", "Перезапустить для обновления", "Redémarrer pour mettre à jour"],
  "Restart to finish updating": ["请重启完成更新", "再起動して更新を完了", "다시 시작해 업데이트를 완료하세요", "Перезапустите для завершения обновления", "Redémarrez pour terminer la mise à jour"],
  "File location": ["文件位置", "ファイルの場所", "파일 위치", "Расположение файла", "Emplacement du fichier"],
  "Download scope": ["下载范围", "ダウンロード範囲", "다운로드 범위", "Диапазон загрузки", "Sélection à télécharger"],
  "Tasks": ["任务", "タスク", "작업", "Задачи", "Tâches"],
  "All tasks": ["全部任务", "すべて", "모든 작업", "Все задачи", "Toutes les tâches"],
  "Queued": ["队列中", "待機・実行中", "대기 및 진행", "В очереди", "En cours"],
  "Finished": ["已结束", "終了", "완료됨", "Завершённые", "Terminées"],
  "Clear list": ["清除记录", "履歴を消去", "기록 지우기", "Очистить записи", "Effacer les entrées"],
  "Keep downloaded files": ["已下载的文件会保留。", "ダウンロード済みのファイルは保持されます。", "다운로드한 파일은 유지됩니다.", "Скачанные файлы сохранятся.", "Les fichiers téléchargés seront conservés."],
  "Loading full image": ["正在加载高清图", "高画質の画像を読み込み中", "고화질 이미지 불러오는 중", "Загрузка изображения", "Chargement de l’image HD"],
  "Retry full image": ["重新加载高清图", "高画質の画像を再読み込み", "고화질 이미지 다시 로드", "Загрузить изображение снова", "Recharger l’image HD"],
  "Preview unavailable": ["缩略图不可用", "プレビューなし", "미리 보기 없음", "Миниатюра недоступна", "Aperçu indisponible"],
  "Local photos": ["本地图库", "ローカル写真", "로컬 사진", "Локальные фото", "Photos locales"],
  January: ["1月", "1月", "1월", "январь", "janvier"],
  February: ["2月", "2月", "2월", "февраль", "février"],
  March: ["3月", "3月", "3월", "март", "mars"],
  April: ["4月", "4月", "4월", "апрель", "avril"],
  May: ["5月", "5月", "5월", "май", "mai"],
  June: ["6月", "6月", "6월", "июнь", "juin"],
  July: ["7月", "7月", "7월", "июль", "juillet"],
  August: ["8月", "8月", "8월", "август", "août"],
  September: ["9月", "9月", "9월", "сентябрь", "septembre"],
  October: ["10月", "10月", "10월", "октябрь", "octobre"],
  November: ["11月", "11月", "11월", "ноябрь", "novembre"],
  December: ["12月", "12月", "12월", "декабрь", "décembre"],
  Theme: ["主题", "テーマ", "테마", "Тема", "Thème"],
  Storage: [
    "下载与存储",
    "ダウンロードと保存先",
    "다운로드 및 저장",
    "Загрузка и хранение",
    "Téléchargements et stockage",
  ],
  "Use HH:mm": [
    "请输入 00:00–23:59",
    "00:00–23:59 で入力",
    "00:00–23:59로 입력",
    "Введите время 00:00–23:59",
    "Saisissez une heure de 00:00 à 23:59",
  ],
  "Enter 1–1439 minutes": [
    "请输入 1–1439 分钟",
    "1–1439 分で入力",
    "1–1439분 입력",
    "Введите от 1 до 1439 минут",
    "Saisissez de 1 à 1439 minutes",
  ],
  Display: ["显示器", "ディスプレイ", "디스플레이", "Монитор", "Écran"],
  "Desktop and startup": ["桌面与启动", "デスクトップと起動", "데스크톱 및 시작", "Рабочий стол и запуск", "Bureau et démarrage"],
  "Daily wallpaper": ["每日更换", "毎日の壁紙", "매일 변경", "Ежедневная смена", "Changement quotidien"],
  "Periodic wallpaper": ["周期更换", "定期的な変更", "주기적 변경", "Смена по интервалу", "Changement périodique"],
  "Updates and archive": ["更新与归档", "更新とアーカイブ", "업데이트 및 보관함", "Обновления и архив", "Mises à jour et archives"],
  Updates: ["软件更新", "アプリの更新", "앱 업데이트", "Обновления", "Mises à jour"],
  Close: ["关闭", "閉じる", "닫기", "Закрыть", "Fermer"],
  Previous: ["上一张", "前へ", "이전", "Назад", "Précédent"],
  Next: ["下一张", "次へ", "다음", "Далее", "Suivant"],
  "Bing Wallpaper Library": [
    "必应每日壁纸库",
    "Bing 毎日の壁紙",
    "Bing 일일 배경 화면",
    "Библиотека обоев Bing",
    "Photothèque Bing",
  ],
  Diagnostics: [
    "问题反馈与诊断",
    "フィードバックと診断",
    "피드백 및 진단",
    "Отзывы и диагностика",
    "Retours et diagnostic",
  ],
  "Copy log": ["复制日志", "ログをコピー", "로그 복사", "Копировать журнал", "Copier le journal"],
  "Open log": ["打开日志", "ログを開く", "로그 열기", "Открыть журнал", "Ouvrir le journal"],
  "Create issue": [
    "提交 GitHub 问题",
    "GitHub で報告",
    "GitHub에 문제 보고",
    "Сообщить в GitHub",
    "Signaler sur GitHub",
  ],
  Copied: ["已复制", "コピーしました", "복사됨", "Скопировано", "Copié"],
  Back: ["后退", "戻る", "뒤로", "Назад", "Retour"],
  Forward: ["前进", "進む", "앞으로", "Вперёд", "Avancer"],
  Blue: ["蓝色", "ブルー", "파랑", "Синий", "Bleu"],
  Purple: ["紫色", "パープル", "보라", "Фиолетовый", "Violet"],
  Green: ["绿色", "グリーン", "초록", "Зелёный", "Vert"],
  "Font size": ["字号", "文字サイズ", "글자 크기", "Размер шрифта", "Taille du texte"],
  "Start download": [
    "开始下载",
    "ダウンロード開始",
    "다운로드 시작",
    "Начать загрузку",
    "Démarrer le téléchargement",
  ],
  "Remove task": ["删除任务", "タスクを削除", "작업 삭제", "Удалить задачу", "Supprimer la tâche"],
  Zoom: ["缩放", "ズーム", "확대/축소", "Масштаб", "Zoom"],
  Resume: ["继续", "再開", "계속", "Продолжить", "Reprendre"],
  Cancelled: ["已取消", "キャンセル済み", "취소됨", "Отменено", "Annulé"],
  Pause: ["暂停", "一時停止", "일시 정지", "Пауза", "Pause"],
  Retry: ["重试", "再試行", "재시도", "Повторить", "Réessayer"],
  "Some wallpaper sources are unavailable": [
    "部分壁纸来源暂时无法连接", "一部の壁紙の配信元に接続できません", "일부 배경화면 서버에 연결할 수 없습니다",
    "Некоторые источники обоев недоступны", "Certaines sources de fonds d’écran sont indisponibles",
  ],
  "Retry after": ["可重试时间", "再試行可能時刻", "다시 시도 가능 시간", "Повторите после", "Réessayer après"],
  "Insert field": ["插入字段", "項目を挿入", "필드 삽입", "Вставить поле", "Insérer un champ"],
  "Date and title": ["日期和标题", "日付とタイトル", "날짜 및 제목", "Дата и название", "Date et titre"],
  "Image title": ["图片标题", "画像のタイトル", "이미지 제목", "Название", "Titre de l’image"],
  "Image date": ["收录日期", "日付", "날짜", "Дата", "Date"],
  "Image source": ["图片来源", "画像の提供元", "이미지 출처", "Источник", "Source"],
  Resolution: ["分辨率", "解像度", "해상도", "Разрешение", "Résolution"],
  "Invalid file name or field": ["文件名或字段无效", "ファイル名または項目が無効です", "파일 이름 또는 필드가 잘못되었습니다", "Неверное имя файла или поле", "Nom ou champ invalide"],
  Save: ["保存", "保存", "저장", "Сохранить", "Enregistrer"],
  Cancel: ["取消", "キャンセル", "취소", "Отмена", "Annuler"],
  Region: ["更新地区", "更新地域", "업데이트 지역", "Регион обновлений", "Région des mises à jour"],
  Done: ["已完成", "完了", "완료", "Готово", "Terminé"],
  Waiting: ["等待中", "待機中", "대기 중", "Ожидание", "En attente"],
  Active: ["下载中", "ダウンロード中", "다운로드 중", "Загрузка", "En cours"],
  Applied: [
    "已设置桌面壁纸",
    "壁紙を設定しました",
    "배경화면 설정 완료",
    "Обои установлены",
    "Fond d’écran appliqué",
  ],
  Disconnected: ["显示器已断开", "画面が未接続", "연결이 끊긴 화면", "Экран отключён", "Écran déconnecté"],
  Empty: [
    "暂无下载任务",
    "ダウンロードはありません",
    "다운로드 없음",
    "Нет загрузок",
    "Aucun téléchargement",
  ],
  Wallpapers: ["张壁纸", "枚の壁紙", "개 배경화면", "обоев", "fonds d’écran"],
  Select: ["选择", "選択", "선택", "Выбрать", "Sélectionner"],
};
export function t(key: string) {
  return translations().labels[key] ?? key;
}
// Site tags share words with settings (e.g. "dark"). Use the slug as
// a separate namespace to preserve the system theme and the site's original title.
export function motionTopic(key:string, original:string) {
  return topicNames[key.replace(/^tag:/, "")]?.[topicLocale()] ?? t(original);
}
export function motionSearch(input:string) {
  const phrase = input.trim().toLowerCase();
  if (!phrase || /^[\x00-\x7f]*$/.test(phrase)) return input;
  // Keep a local-language search useful even after switching the interface language.
  for (const [key,names] of Object.entries(topicNames)) {
    if (names.some(name => name.toLowerCase() === phrase)) return key.replace(/-/g, " ");
  }
  return input;
}
const languageChoice = computed(() => preferences()?.language);
const translations = computed(() => {
  const choice = languageChoice();
  if (!choice) return { locale: "", labels: {} as Record<string, string> };
  // The host can restore the system locale asynchronously after an override.
  const systemTag = choice === "system" ? (localeSettings().languages[0] || locale()) : "";
  const translated = JSON.parse(Library.labels(choice, systemTag, JSON.stringify(keys)));
  const ix = ["zh", "ja", "ko", "ru", "fr"].indexOf(translated.locale.split("-")[0]);
  for (const [key, variants] of Object.entries(extras))
    translated.labels[key] = ix < 0 ? key : variants[ix];
  return translated as { locale: string; labels: Record<string, string> };
});

const topicLocale = computed(() => ["zh", "ja", "ko", "ru", "fr"].indexOf(translations().locale.split("-")[0]));
let themeApplied = false;
function accept(raw: string) {
  const value: Preferences = JSON.parse(raw);
  if (value.theme_preference !== "light" && value.theme_preference !== "dark") value.theme_preference = "system";
  value.language ??= "system";
  uiFontSize.set(Math.min(20, Math.max(10, value.ui_font_size ?? 12)));
  if (!themeApplied) {
    const light = "#0071d4",
      dark = "#0877cf";
    setTheme({
      cssVars: {
        light: {
          background: "#f2f2f7",
          foreground: "#171719",
          card: "rgba(255,255,255,0.60)",
          sidebar: "#e3e2e1",
          muted: "#dedee2",
          "muted-foreground": "#4c4c53",
          accent: "rgba(0,0,0,.05)",
          border: "rgba(0,0,0,.08)",
          input: "rgba(60,60,67,.30)",
          popover: "#fafafc",
          "popover-foreground": "#171719",
          "sidebar-accent": "rgba(0,0,0,.10)",
          destructive: "#b23844",
          "danger-fill": "#ae3440",
          primary: light,
          ring: light,
          "primary-foreground": "#ffffff",
        },
        dark: {
          background: "#1c1c1f",
          foreground: "#fafafa",
          card: "rgba(40,40,40,.62)",
          sidebar: "#131313",
          muted: "#424246",
          "muted-foreground": "#c6c6cb",
          accent: "rgba(255,255,255,.10)",
          border: "rgba(255,255,255,.13)",
          input: "rgba(235,235,245,.30)",
          popover: "#1c1c1f",
          "popover-foreground": "#fafafa",
          "sidebar-accent": "rgba(255,255,255,.145)",
          destructive: "#ffadb4",
          "danger-fill": "#ad3441",
          primary: dark,
          ring: "#84d4f4",
          "primary-foreground": "#ffffff",
        },
      },
    });
    themeApplied = true;
  }
  if (preferences()?.theme_preference !== value.theme_preference) setColorScheme(value.theme_preference);
  const languageChanged = preferences()?.language !== value.language;
  preferences.set(value);
  if (languageChanged) setLocale(value.language === "system" ? null : translations().locale);
}
// Apply disk operations in input order, including a change made during startup.
let pendingPreference = Promise.resolve();
function readOrEdit(action: () => Promise<string>) {
  const result = pendingPreference.then(action).then(accept);
  pendingPreference = result.catch(() => {});
  return result;
}
export function loadPreferences() {
  return readOrEdit(() => Library.preferences());
}
export function configure(patch: Partial<Preferences>, schedule = false) {
  const raw = JSON.stringify(patch);
  return readOrEdit(() => schedule ? Library.configureSchedule(raw) : Library.configure(raw));
}
export async function run(action: () => unknown) {
  try { await action(); }
  catch (error) { reportError(error); }
}
export async function startup(enabled: boolean) {
  await readOrEdit(async () => {
    const previous = preferences()!;
    if (enabled && previous.periodic_task_enabled) throw Error(t("Enable periodic task scheduler"));
    await Library.configureStartup(enabled);
    try {
      return await Library.configure(JSON.stringify({ startup_enabled: enabled }));
    } catch (error) {
      await Library.configureStartup(previous.startup_enabled);
      throw error;
    }
  });
}
// Show the last choice immediately, even if the scheduler is still writing
// or the settings page is reopened. Only the persisted value drives timers.
const requestedDaily = signal<boolean | null>(null);
export const dailyEnabled = () => requestedDaily() ?? preferences()?.auto_wallpaper_enabled ?? false;

export function setDailyEnabled(enabled: boolean) {
  if (enabled === dailyEnabled()) return;
  const saving = requestedDaily() !== null;
  requestedDaily.set(enabled);
  if (saving) return;
  void run(async () => {
    try {
      for (;;) {
        const next = dailyEnabled();
        await configure({ auto_wallpaper_enabled: next }, true);
        // Intermediate clicks collapse to at most one outstanding change.
        if (next === dailyEnabled()) break;
      }
    } finally {
      // On error the native transaction restores the original plan.
      requestedDaily.set(null);
    }
  });
}

export function setPeriodicEnabled(enabled: boolean) {
  return readOrEdit(async () => {
    const disableStartup = enabled && preferences()?.startup_enabled;
    if (disableStartup) await Library.configureStartup(false);
    try {
      return await Library.configureSchedule(JSON.stringify({ periodic_task_enabled: enabled }));
    } catch (error) {
      if (disableStartup) await Library.configureStartup(true);
      throw error;
    }
  });
}
