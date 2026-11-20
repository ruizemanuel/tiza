/*
 * Todos los textos de la interfaz del producto, en inglés (EN) y en español (ES). EN fija las claves; ES tiene que
 * tener las mismas y usar las mismas variables `{var}` (lo comprueba test/i18n.test.ts). El español es el de Emanuel,
 * con voseo. Ningún texto afirma algo que no se haya medido.
 */

export type Lang = 'en' | 'es';

/** El nombre de cada idioma, escrito en ese idioma: no se traduce. */
export const LANGUAGE_NAMES: Record<Lang, string> = { en: 'English', es: 'Español' };

export const EN = {
  'common.loading': 'Loading…',
  'common.dismiss': 'Dismiss',
  'common.skipToContent': 'Skip to content',

  'nav.label': 'Main',
  'nav.home': 'Home',
  'nav.settings': 'Settings',

  'shell.offline': 'Offline: changes stay on this device until you reconnect.',
  'shell.cloudImagesOff': "Cloud images are off for the whole project: the app works as 'Only my devices'",
  'shell.writeError': 'A change could not be saved. Check your connection or sign in again.',

  'signin.title': 'Exit tickets on paper',
  'signin.lead': 'Print a short ticket, photograph the answers and review what your class wrote.',
  'signin.google': 'Sign in with Google',
  'signin.demo': 'Try the demo',
  'signin.demoHint': 'No account needed.',
  'signin.working': 'Signing in…',
  'signin.error': 'Could not sign in. Try again.',
  'signin.language': 'Language',

  'home.title': 'Classes and tickets',
  'home.intro': 'Start with a class, then write a ticket for it.',

  'page.demo': 'Demo',
  'page.classNew': 'New class',
  'page.class': 'Class',
  'page.ticketNew': 'New ticket',

  'ticket.tabs': 'Ticket pages',
  'ticket.page.edit': 'Edit',
  'ticket.page.print': 'Print',
  'ticket.page.capture': 'Capture',
  'ticket.page.read': 'Read',
  'ticket.page.review': 'Review',
  'ticket.page.results': 'Results',
  'ticket.page.act': 'Act',
  'ticket.status.draft': 'Draft',
  'ticket.status.approved': 'Approved',
  'ticket.grade': 'Grade: {grade}',
  'ticket.notFound': 'This ticket does not exist, or it belongs to another account.',
  'ticket.loadError': 'This ticket could not be loaded. Sign in again and retry.',

  'settings.saved': 'Saved',
  'settings.saveError': 'Could not save this change. Try again.',
  'settings.images.title': 'Where slips are read',
  'settings.images.hint': 'Choose whether photos of the answer boxes may go to a cloud model.',
  'settings.images.default': 'Default',
  'settings.images.devices_only.title': 'Only my devices',
  'settings.images.devices_only.body':
    'No image goes to a cloud model. Slips from the phone wait for the computer, there is no cloud tiebreak, and disputed boxes go to review. If you have no device that can read, the app tells you and offers manual entry or a change of preference.',
  'settings.images.auto.title': 'Automatic',
  'settings.images.auto.body':
    'Reads on the computer if it was active in the last 24 hours, and in the cloud if not. The cloud gives a third reading of disputed boxes. You can always ask to read now in the cloud.',
  'settings.images.auto.tiebreakOff': 'That third reading only orders the options you review.',
  'settings.images.cloud.title': 'Cloud',
  'settings.images.cloud.body': 'Slips are read in the cloud as soon as there is a connection.',
  'settings.language.title': 'Language',
  'settings.language.hint': 'Generated tickets use the language of the class, not this one.',
  'settings.account.title': 'Account',
  'settings.account.google': 'Signed in as {name}.',
  'settings.account.googleNoName': 'Signed in with Google.',
  'settings.account.demo': 'Demo account, without sign-in.',
  'settings.account.demoHint': 'After you sign out of the demo account, its data can no longer be opened.',
  'settings.signOut': 'Sign out',
  'settings.signOutError': 'Could not sign out. Try again.',

  'source.ON_DEVICE': 'On this device',
  'source.IN_CLOUD': 'In the cloud',
  'source.RECORDED': 'Recorded reading',
  'source.why': 'Why this route',
  'source.sent': 'What was sent',
  'source.model': 'Model',
  'source.why.ON_DEVICE': 'Gemini Nano is available in this browser',
  'source.why.IN_CLOUD': 'There is no local model, or you chose the cloud',
  'source.why.RECORDED': "The cloud's daily quota ran out: you are seeing a reading recorded earlier with these same slips",
  'source.sent.read': 'only the answer boxes, without questions, QR codes, numbers or names',
  'source.sent.generate': 'the topic, the grade and the language',
  'source.sent.classify': 'wrong answers as text, without numbers or names',
  'source.sent.plan': 'counts and descriptions of errors, never students',
  'source.sent.note': 'nothing: it was written on this device',
  'source.sent.template': "the group's error and the size of the class, without names",
  'source.sent.message': 'a summary of the class, without names',
  'source.sent.RECORDED': 'nothing was sent: it is a reading recorded earlier with these same slips',
};

export type StringKey = keyof typeof EN;

export const ES: Record<StringKey, string> = {
  'common.loading': 'Cargando…',
  'common.dismiss': 'Cerrar',
  'common.skipToContent': 'Ir al contenido',

  'nav.label': 'Principal',
  'nav.home': 'Inicio',
  'nav.settings': 'Ajustes',

  'shell.offline': 'Sin conexión: los cambios quedan en este equipo hasta que vuelvas a conectarte.',
  'shell.cloudImagesOff': "Las imágenes en la nube están apagadas para todo el proyecto: la app funciona como 'Solo mis dispositivos'",
  'shell.writeError': 'Un cambio no se pudo guardar. Revisá la conexión o volvé a ingresar.',

  'signin.title': 'Tickets de salida en papel',
  'signin.lead': 'Imprimí un ticket corto, fotografiá las respuestas y revisá qué escribió tu curso.',
  'signin.google': 'Ingresar con Google',
  'signin.demo': 'Probar la demo',
  'signin.demoHint': 'No hace falta una cuenta.',
  'signin.working': 'Ingresando…',
  'signin.error': 'No se pudo ingresar. Probá de nuevo.',
  'signin.language': 'Idioma',

  'home.title': 'Cursos y tickets',
  'home.intro': 'Empezá por un curso y después armá un ticket para él.',

  'page.demo': 'Demo',
  'page.classNew': 'Nuevo curso',
  'page.class': 'Curso',
  'page.ticketNew': 'Nuevo ticket',

  'ticket.tabs': 'Páginas del ticket',
  'ticket.page.edit': 'Editar',
  'ticket.page.print': 'Imprimir',
  'ticket.page.capture': 'Capturar',
  'ticket.page.read': 'Leer',
  'ticket.page.review': 'Revisar',
  'ticket.page.results': 'Resultados',
  'ticket.page.act': 'Actuar',
  'ticket.status.draft': 'Borrador',
  'ticket.status.approved': 'Aprobado',
  'ticket.grade': 'Grado: {grade}',
  'ticket.notFound': 'Este ticket no existe, o es de otra cuenta.',
  'ticket.loadError': 'No se pudo abrir este ticket. Volvé a ingresar y probá de nuevo.',

  'settings.saved': 'Guardado',
  'settings.saveError': 'No se pudo guardar este cambio. Probá de nuevo.',
  'settings.images.title': 'Dónde se leen las tiras',
  'settings.images.hint': 'Elegí si las fotos de los casilleros pueden ir a un modelo en la nube.',
  'settings.images.default': 'Por defecto',
  'settings.images.devices_only.title': 'Solo mis dispositivos',
  'settings.images.devices_only.body':
    'Ninguna imagen va a un modelo en la nube. Las tiras del teléfono esperan a la compu, no hay desempate en la nube y las disputas van a revisión. Si no tenés un equipo que lea, la app te avisa y te ofrece cargar a mano o cambiar la preferencia.',
  'settings.images.auto.title': 'Automático',
  'settings.images.auto.body':
    'Lee en la compu si estuvo activa en las últimas 24 horas, y en la nube si no. La nube hace una tercera lectura de las disputas. Siempre podés pedir que se lea ahora en la nube.',
  'settings.images.auto.tiebreakOff': 'Esa tercera lectura solo ordena las opciones que revisás.',
  'settings.images.cloud.title': 'Nube',
  'settings.images.cloud.body': 'Las tiras se leen en la nube apenas hay conexión.',
  'settings.language.title': 'Idioma',
  'settings.language.hint': 'Los tickets generados salen en el idioma del curso, no en este.',
  'settings.account.title': 'Cuenta',
  'settings.account.google': 'Ingresaste como {name}.',
  'settings.account.googleNoName': 'Ingresaste con Google.',
  'settings.account.demo': 'Cuenta de demo, sin ingreso.',
  'settings.account.demoHint': 'Después de salir de la cuenta de demo, sus datos ya no se pueden abrir.',
  'settings.signOut': 'Salir',
  'settings.signOutError': 'No se pudo salir. Probá de nuevo.',

  'source.ON_DEVICE': 'En este dispositivo',
  'source.IN_CLOUD': 'En la nube',
  'source.RECORDED': 'Lectura grabada',
  'source.why': 'Por qué esta ruta',
  'source.sent': 'Qué se envió',
  'source.model': 'Modelo',
  'source.why.ON_DEVICE': 'Gemini Nano está disponible en este navegador',
  'source.why.IN_CLOUD': 'No hay modelo local, o elegiste la nube',
  'source.why.RECORDED': 'Se agotó la cuota diaria de la nube: ves una lectura grabada antes con estas mismas tiras',
  'source.sent.read': 'solo los casilleros, sin enunciados, QR, números ni nombres',
  'source.sent.generate': 'el tema, el grado y el idioma',
  'source.sent.classify': 'respuestas incorrectas como texto, sin números ni nombres',
  'source.sent.plan': 'conteos y descripciones de errores, nunca alumnos',
  'source.sent.note': 'nada: se escribió en este dispositivo',
  'source.sent.template': 'el error del grupo y el tamaño del curso, sin nombres',
  'source.sent.message': 'un resumen del curso, sin nombres',
  'source.sent.RECORDED': 'no se envió nada: es una lectura grabada antes con estas mismas tiras',
};

const STRINGS: Record<Lang, Record<StringKey, string>> = { en: EN, es: ES };

/** El texto de `key` en `lang`, con cada `{var}` reemplazada por su valor. Una variable sin valor queda como está. */
export function translate(lang: Lang, key: StringKey, vars?: Record<string, string | number>): string {
  const text = STRINGS[lang][key];
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : match));
}
