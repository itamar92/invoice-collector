/**
 * Privacy policy and terms of use, in Hebrew and English (Google's OAuth review reads the English one).
 * `{operator}` and `{contact}` are filled from the server's LEGAL_OPERATOR / LEGAL_CONTACT_EMAIL (GET /api/legal);
 * `{app}` is the app's name. Update LEGAL_UPDATED whenever a text changes.
 */

export type LegalDocId = 'privacy' | 'terms';
export type Lang = 'he' | 'en';

/** A paragraph, or a bulleted list. */
export type Block = string | { list: string[] };
export interface Section { h: string; body: Block[] }
export interface LegalDoc { title: string; intro: string; sections: Section[] }

export const LEGAL_UPDATED = '2026-11-29';

export const UI: Record<Lang, Record<'updated' | 'privacy' | 'terms' | 'back' | 'other' | 'noContact', string>> = {
  he: {
    updated: 'עודכן לאחרונה:',
    privacy: 'מדיניות פרטיות',
    terms: 'תנאי שימוש',
    back: 'חזרה לאפליקציה',
    other: 'English',
    noContact: 'דרך מפעיל השרת',
  },
  en: {
    updated: 'Last updated:',
    privacy: 'Privacy Policy',
    terms: 'Terms of Use',
    back: 'Back to the app',
    other: 'עברית',
    noContact: 'through the operator of this server',
  },
};

const PRIVACY_EN: LegalDoc = {
  title: 'Privacy Policy',
  intro:
    '{app} ("the app", "we") collects invoices and receipts from your email and cloud storage, reads their details, files the '
    + 'documents in your cloud storage and passes expenses to your accounting system. This policy explains what data the app '
    + 'handles, why, and what control you have over it. The app at this address is operated by {operator}.',
  sections: [
    {
      h: '1. Information we collect',
      body: [
        { list: [
          'Account details: your email address, name, a hashed (never plain-text) password, and, if you sign in with Google, '
            + 'your Google account ID, email address and name (scopes: openid, email, profile).',
          'Gmail data, only after you connect Gmail: messages that look like invoices or receipts, or that carry the label you chose, '
            + 'including the sender, subject, date, message text and attachments. The app also adds a label to messages it has '
            + 'handled and may mark them as read. If you allow sending, the app sends an email from your account only to deliver '
            + 'an invoice to the accounting inbox address you configured.',
          'Cloud storage: if you connect Google Drive or Dropbox, the app creates folders and saves invoice files there, and may read '
            + 'files you place in the app\'s own inbox folder in order to file them.',
          'Documents you send directly: photos and PDFs you upload in the app or send to its Telegram bot.',
          'Invoice details extracted from documents: vendor name, dates, amounts, VAT, document numbers and categories, plus the '
            + 'vendor rules ("recipes") and settings you configure.',
          'Credentials for services you connect (OAuth tokens, API keys for your accounting system or AI provider). They are '
            + 'stored encrypted and are never shown back in the app.',
          'Technical data: a session cookie that keeps you signed in, browser push-notification subscriptions if you turn '
            + 'notifications on, server logs, and counts of AI requests. We use no advertising or analytics cookies and no tracking.',
        ] },
      ],
    },
    {
      h: '2. How we use it',
      body: [
        'We use your data only to provide the features you see in the app: finding invoices and receipts, extracting their details, '
          + 'checking them for errors and duplicates, filing them in your storage, sending expenses to your accounting system, '
          + 'showing you what needs your attention and notifying you about it, and keeping your account secure.',
        'We do not sell your data, use it for advertising, or build profiles of you.',
      ],
    },
    {
      h: '3. Google user data and the Limited Use requirements',
      body: [
        '{app}\'s use and transfer to any other app of information received from Google APIs will adhere to the '
          + 'Google API Services User Data Policy, including the Limited Use requirements.',
        { list: [
          'Data from Gmail and Google Drive is used only to provide and improve the invoice-collection features you set up, '
            + 'and only as you can see them in the app.',
          'It is transferred to others only as needed to provide those features (see section 4), to comply with law, for '
            + 'security, or as part of a merger or acquisition with your notice.',
          'It is never used for advertising, including retargeting or interest-based ads, and never sold.',
          'No person reads it, unless you ask us to for support, it is needed for security or to investigate abuse, or the law '
            + 'requires it. Day-to-day processing is fully automated.',
          'It is not used to develop, improve or train generalized artificial intelligence or machine learning models.',
        ] },
      ],
    },
    {
      h: '4. Services that receive data',
      body: [
        'To do its job the app passes data to the following services. Each handles it under its own privacy policy.',
        { list: [
          'Google (Gmail, Google Drive, Sign in with Google) and Dropbox: the accounts you connect.',
          'Morning (Green Invoice): expense details and the invoice file, sent to your own Morning account.',
          'An AI provider you choose in Settings (Anthropic, OpenAI or Google Gemini, or an AI agent you run yourself): when no '
            + 'vendor rule fits a document, its text (or, for a scan, the image) is sent to that provider only to extract the '
            + 'invoice details. This uses the provider\'s API with your or the operator\'s API key, not a consumer chat service. '
            + 'You can turn AI off in Settings.',
          'Telegram: if you send receipts to the app\'s Telegram bot, Telegram carries those messages. A shared bot may be run by '
            + 'another server that only passes your files through to this one.',
          'Your browser\'s push service (Apple, Google, Mozilla, Microsoft): short notification texts, if you enable notifications.',
          'Vendor websites: when an invoice email has only a link, the app downloads the document from that link.',
          'The hosting provider that runs the server.',
        ] },
        'We may also disclose data if the law requires it.',
      ],
    },
    {
      h: '5. Storage and security',
      body: [
        'Data is kept in a database on the operator\'s server, with a separate database for each user. Stored credentials are '
          + 'encrypted (AES-256-GCM), the app is served only over HTTPS, and passwords are stored only as salted hashes. '
          + 'No system is perfectly secure, but we take reasonable measures to protect your data.',
      ],
    },
    {
      h: '6. Retention and deletion',
      body: [
        { list: [
          'We keep your data while your account exists.',
          'You can disconnect any service in Settings at any time; its credentials are deleted from the app. You can also revoke '
            + 'the app\'s access to your Google account at https://myaccount.google.com/permissions.',
          'You can clear the list of collected documents and emails in Settings.',
          'To delete your account and all of its data, contact us at {contact}. We will delete it within 30 days, except '
            + 'where the law requires us to keep something.',
          'Files already saved in your Google Drive or Dropbox and expenses already sent to Morning are in your own accounts and '
            + 'stay there; delete them there if you wish.',
        ] },
      ],
    },
    {
      h: '7. Your rights',
      body: [
        'You may ask to see the data we hold about you, to correct it, or to delete it, under the Israeli Privacy Protection '
          + 'Law and any other law that applies to you. Contact us at {contact}.',
      ],
    },
    {
      h: '8. Children',
      body: ['The app is not meant for anyone under 18, and we do not knowingly collect their data.'],
    },
    {
      h: '9. Changes to this policy',
      body: [
        'If we change this policy we will update the date at the top of this page. If a change materially affects how your data '
          + 'is used, we will tell you in the app before it takes effect.',
      ],
    },
    {
      h: '10. Contact',
      body: ['Questions or requests about privacy: {contact}.'],
    },
  ],
};

const PRIVACY_HE: LegalDoc = {
  title: 'מדיניות פרטיות',
  intro:
    '{app} ("האפליקציה", "אנחנו") אוספת חשבוניות וקבלות מהמייל ומהאחסון בענן שלך, קוראת את פרטיהן, מתייקת את המסמכים '
    + 'באחסון שלך ומעבירה את ההוצאות למערכת הנהלת החשבונות שלך. המדיניות הזו מסבירה אילו נתונים האפליקציה מעבדת, למה, '
    + 'ומה השליטה שלך עליהם. האפליקציה בכתובת הזו מופעלת על ידי {operator}.',
  sections: [
    {
      h: '1. המידע שאנחנו אוספים',
      body: [
        { list: [
          'פרטי חשבון: כתובת אימייל, שם, סיסמה שמורה כגיבוב (לעולם לא כטקסט גלוי), ואם נכנסים עם Google — מזהה חשבון Google, '
            + 'כתובת האימייל והשם (הרשאות openid, email, profile).',
          'נתוני Gmail, רק אחרי שחיברת את Gmail: הודעות שנראות כמו חשבוניות או קבלות, או שמסומנות בתווית שבחרת, כולל השולח, '
            + 'הנושא, התאריך, תוכן ההודעה והקבצים המצורפים. האפליקציה גם מוסיפה תווית להודעות שטופלו ועשויה לסמן אותן כנקראו. '
            + 'אם התרת שליחה, האפליקציה שולחת מייל מהחשבון שלך רק כדי להעביר חשבונית לכתובת הקליטה של הנהלת החשבונות שהגדרת.',
          'אחסון בענן: אם חיברת את Google Drive או Dropbox, האפליקציה יוצרת בו תיקיות ושומרת בו קבצי חשבוניות, ועשויה לקרוא '
            + 'קבצים שהנחת בתיקיית הקליטה של האפליקציה כדי לתייק אותם.',
          'מסמכים שנשלחים ישירות: תמונות וקובצי PDF שהעלית באפליקציה או שלחת לבוט הטלגרם שלה.',
          'פרטי חשבוניות שחולצו מהמסמכים: שם הספק, תאריכים, סכומים, מע״מ, מספרי מסמכים וקטגוריות, וכן כללי הספקים ("מתכונים") '
            + 'וההגדרות שקבעת.',
          'פרטי גישה לשירותים שחיברת (אסימוני OAuth, מפתחות API למערכת הנהלת החשבונות או לספק ה-AI). הם נשמרים מוצפנים '
            + 'ואף פעם לא מוצגים חזרה באפליקציה.',
          'נתונים טכניים: עוגיית התחברות שמשאירה אותך מחובר/ת, מינויי התראות דחיפה בדפדפן אם הפעלת התראות, יומני שרת, '
            + 'ומונה של בקשות AI. אין עוגיות פרסום או ניתוח, ואין מעקב.',
        ] },
      ],
    },
    {
      h: '2. איך אנחנו משתמשים במידע',
      body: [
        'אנחנו משתמשים בנתונים רק כדי לספק את מה שרואים באפליקציה: איתור חשבוניות וקבלות, חילוץ הפרטים שלהן, בדיקת שגיאות '
          + 'וכפילויות, תיוק באחסון שלך, שליחת הוצאות למערכת הנהלת החשבונות, הצגת מה שמחכה לטיפולך והתראה עליו, ושמירה על '
          + 'אבטחת החשבון.',
        'אנחנו לא מוכרים את הנתונים, לא משתמשים בהם לפרסום ולא בונים עליך פרופיל.',
      ],
    },
    {
      h: '3. נתוני משתמש מ-Google ודרישות Limited Use',
      body: [
        'השימוש של {app} במידע שמתקבל מממשקי Google, והעברתו לכל אפליקציה אחרת, יעמדו במדיניות נתוני המשתמש של שירותי ה-API '
          + 'של Google (Google API Services User Data Policy), כולל דרישות ה-Limited Use.',
        { list: [
          'נתונים מ-Gmail ומ-Google Drive משמשים רק כדי לספק ולשפר את איסוף החשבוניות שהגדרת, וכפי שהוא גלוי לך באפליקציה.',
          'הם מועברים לאחרים רק ככל שנדרש כדי לספק את השירותים האלה (ראו סעיף 4), כדי לציית לחוק, לצורכי אבטחה, או במסגרת '
            + 'מיזוג או רכישה בהודעה מראש.',
          'הם לא משמשים לעולם לפרסום, כולל פרסום חוזר או מבוסס תחומי עניין, ולא נמכרים.',
          'אף אדם לא קורא אותם, אלא אם ביקשת זאת לצורך תמיכה, הדבר נדרש לאבטחה או לחקירת שימוש לרעה, או שהחוק מחייב. '
            + 'העיבוד השוטף אוטומטי לגמרי.',
          'הם לא משמשים לפיתוח, לשיפור או לאימון של מודלים כלליים של בינה מלאכותית או למידת מכונה.',
        ] },
      ],
    },
    {
      h: '4. שירותים שמקבלים נתונים',
      body: [
        'כדי לעשות את עבודתה, האפליקציה מעבירה נתונים לשירותים הבאים. כל אחד מהם מטפל בהם לפי מדיניות הפרטיות שלו.',
        { list: [
          'Google (Gmail, Google Drive, כניסה עם Google) ו-Dropbox: החשבונות שחיברת.',
          'Morning (חשבונית ירוקה): פרטי ההוצאה וקובץ החשבונית, לחשבון ה-Morning שלך.',
          'ספק AI שבחרת בהגדרות (Anthropic, OpenAI או Google Gemini, או סוכן AI שמופעל אצלך): כשאין כלל ספק שמתאים למסמך, '
            + 'הטקסט שלו (או התמונה, במסמך סרוק) נשלח לספק רק כדי לחלץ את פרטי החשבונית. זה נעשה דרך ממשק ה-API של הספק עם '
            + 'מפתח שלך או של המפעיל, לא דרך שירות צ׳אט לצרכנים. אפשר לכבות את ה-AI בהגדרות.',
          'טלגרם: אם שלחת קבלות לבוט הטלגרם של האפליקציה, טלגרם מעבירה את ההודעות. בוט משותף עשוי לפעול משרת אחר שרק מעביר '
            + 'את הקבצים שלך לשרת הזה.',
          'שירות ההתראות של הדפדפן (Apple, Google, Mozilla, Microsoft): טקסטים קצרים של התראות, אם הפעלת התראות.',
          'אתרי ספקים: כשבמייל של חשבונית יש רק קישור, האפליקציה מורידה את המסמך מהקישור.',
          'ספק האירוח שמריץ את השרת.',
        ] },
        'ייתכן גם שנמסור נתונים אם החוק מחייב זאת.',
      ],
    },
    {
      h: '5. אחסון ואבטחה',
      body: [
        'הנתונים נשמרים במסד נתונים בשרת של המפעיל, עם מסד נפרד לכל משתמש. פרטי גישה שמורים מוצפנים (AES-256-GCM), '
          + 'האפליקציה זמינה רק ב-HTTPS, וסיסמאות נשמרות רק כגיבוב עם salt. אין מערכת מאובטחת לחלוטין, אבל אנחנו נוקטים אמצעים '
          + 'סבירים כדי להגן על הנתונים.',
      ],
    },
    {
      h: '6. שמירה ומחיקה',
      body: [
        { list: [
          'אנחנו שומרים את הנתונים כל עוד החשבון שלך קיים.',
          'אפשר לנתק כל שירות בהגדרות בכל רגע, ופרטי הגישה אליו נמחקים מהאפליקציה. אפשר גם לבטל את הגישה של האפליקציה '
            + 'לחשבון Google בכתובת https://myaccount.google.com/permissions.',
          'אפשר לנקות את רשימת המסמכים והמיילים שנאספו בהגדרות.',
          'כדי למחוק את החשבון ואת כל הנתונים שלו, פנו אלינו: {contact}. נמחק אותם תוך 30 יום, למעט מה שהחוק מחייב לשמור.',
          'קבצים שכבר נשמרו ב-Google Drive או ב-Dropbox שלך והוצאות שכבר נשלחו ל-Morning נמצאים בחשבונות שלך ונשארים שם; '
            + 'אפשר למחוק אותם שם.',
        ] },
      ],
    },
    {
      h: '7. הזכויות שלך',
      body: [
        'לפי חוק הגנת הפרטיות וכל דין אחר שחל עליך, אפשר לבקש לעיין בנתונים שאנחנו מחזיקים עליך, לתקן אותם או למחוק אותם. '
          + 'פנו אלינו: {contact}.',
      ],
    },
    {
      h: '8. קטינים',
      body: ['האפליקציה לא מיועדת למי שמתחת לגיל 18, ואנחנו לא אוספים ביודעין נתונים שלהם.'],
    },
    {
      h: '9. שינויים במדיניות',
      body: [
        'אם נשנה את המדיניות, נעדכן את התאריך בראש העמוד. אם שינוי משפיע מהותית על השימוש בנתונים שלך, נודיע עליו באפליקציה '
          + 'לפני שייכנס לתוקף.',
      ],
    },
    {
      h: '10. יצירת קשר',
      body: ['שאלות או בקשות בנושא פרטיות: {contact}.'],
    },
  ],
};

const TERMS_EN: LegalDoc = {
  title: 'Terms of Use',
  intro:
    'These terms govern your use of {app} at this address, operated by {operator}. By creating an account or using the app '
    + 'you agree to them and to the Privacy Policy. If you do not agree, do not use the app.',
  sections: [
    {
      h: '1. The service',
      body: [
        'The app collects invoices and receipts from Gmail, documents you upload and its Telegram bot, extracts their details '
          + 'with vendor rules and, optionally, AI, files them in your Google Drive or Dropbox, and can send expenses to your '
          + 'Morning account. Features may change over time.',
      ],
    },
    {
      h: '2. Accounts',
      body: [
        { list: [
          'Accounts are by invitation. You must be at least 18 and give accurate details.',
          'Keep your password and API tokens secret. You are responsible for what is done with your account; tell us at once '
            + 'if you think it has been misused.',
          'Connect only email, storage and accounting accounts that you own or are authorized to use.',
        ] },
      ],
    },
    {
      h: '3. Your data and permissions',
      body: [
        'Your documents and data remain yours. You allow the app to access the accounts you connect and to process their content '
          + 'only as needed to provide the service, as described in the Privacy Policy. You can withdraw this at any time by '
          + 'disconnecting the service in Settings or by revoking access in that service.',
      ],
    },
    {
      h: '4. Check the results',
      body: [
        'Automatic reading of documents, by rules or by AI, can make mistakes: a wrong amount, date, vendor or category, a missed '
          + 'document, or a duplicate. You are responsible for reviewing what is filed and what is sent to your accounting system, '
          + 'and for your bookkeeping and tax reporting. The app is not accounting, tax or legal advice.',
      ],
    },
    {
      h: '5. Third-party services',
      body: [
        'The app works with services such as Google, Dropbox, Morning, Telegram and AI providers. Your use of them is subject to '
          + 'their own terms, and any fees they charge (for example, AI usage on your own API key) are yours. We are not '
          + 'responsible for their availability, changes or actions.',
      ],
    },
    {
      h: '6. Acceptable use',
      body: [
        'Do not use the app to break the law, to access accounts or data you are not authorized to, to interfere with or overload '
          + 'the service, to probe or bypass its security, or to process content you have no right to process.',
      ],
    },
    {
      h: '7. Availability and changes',
      body: [
        'We aim to keep the app running but do not promise it will be uninterrupted or error-free. We may change, suspend or stop '
          + 'the service or any feature. If we plan to stop the service, we will try to give reasonable notice so you can '
          + 'export what you need.',
      ],
    },
    {
      h: '8. No warranty',
      body: [
        'The app is provided "as is" and "as available", without warranties of any kind, express or implied, including fitness '
          + 'for a particular purpose, accuracy and non-infringement, to the extent the law allows.',
      ],
    },
    {
      h: '9. Limitation of liability',
      body: [
        'To the extent the law allows, the operator is not liable for any indirect, incidental or consequential damages, or for '
          + 'lost data, profits, or tax or accounting penalties, arising from use of the app or reliance on its results.',
      ],
    },
    {
      h: '10. Ending your use',
      body: [
        'You may stop using the app at any time and ask for your account to be deleted, as described in the Privacy Policy. We '
          + 'may suspend or close an account that breaks these terms or puts the service or other users at risk.',
      ],
    },
    {
      h: '11. Open source',
      body: [
        'The app\'s source code is available under the MIT License. These terms cover the service operated at this address, not '
          + 'your own use of the code.',
      ],
    },
    {
      h: '12. Changes to these terms',
      body: [
        'We may update these terms. We will update the date at the top of this page and, for material changes, tell you in the '
          + 'app. Continuing to use the app after a change means you accept it.',
      ],
    },
    {
      h: '13. Governing law',
      body: [
        'These terms are governed by the laws of the State of Israel, and the competent courts in Israel have exclusive '
          + 'jurisdiction over any dispute about them.',
      ],
    },
    {
      h: '14. Contact',
      body: ['Questions about these terms: {contact}.'],
    },
  ],
};

const TERMS_HE: LegalDoc = {
  title: 'תנאי שימוש',
  intro:
    'התנאים האלה חלים על השימוש ב{app} בכתובת הזו, שמופעלת על ידי {operator}. יצירת חשבון או שימוש באפליקציה מהווים הסכמה '
    + 'לתנאים ולמדיניות הפרטיות. מי שלא מסכים/ה — שלא ישתמש/תשתמש באפליקציה.',
  sections: [
    {
      h: '1. השירות',
      body: [
        'האפליקציה אוספת חשבוניות וקבלות מ-Gmail, ממסמכים שמעלים ומבוט הטלגרם שלה, מחלצת את פרטיהן בעזרת כללי ספקים ולפי '
          + 'הבחירה גם AI, מתייקת אותן ב-Google Drive או ב-Dropbox שלך, ויכולה לשלוח הוצאות לחשבון ה-Morning שלך. היכולות '
          + 'עשויות להשתנות עם הזמן.',
      ],
    },
    {
      h: '2. חשבונות',
      body: [
        { list: [
          'ההצטרפות בהזמנה בלבד. צריך להיות בני 18 ומעלה ולמסור פרטים נכונים.',
          'שמרו את הסיסמה ואת אסימוני ה-API בסוד. האחריות על מה שנעשה בחשבון שלך היא שלך; עדכנו אותנו מיד אם נראה שנעשה בו '
            + 'שימוש לרעה.',
          'חברו רק חשבונות מייל, אחסון והנהלת חשבונות ששייכים לך או שיש לך הרשאה להשתמש בהם.',
        ] },
      ],
    },
    {
      h: '3. הנתונים וההרשאות שלך',
      body: [
        'המסמכים והנתונים שלך נשארים שלך. את/ה מתיר/ה לאפליקציה לגשת לחשבונות שחיברת ולעבד את תוכנם רק ככל שנדרש כדי לספק '
          + 'את השירות, כמתואר במדיניות הפרטיות. אפשר לבטל זאת בכל רגע על ידי ניתוק השירות בהגדרות או ביטול הגישה בשירות עצמו.',
      ],
    },
    {
      h: '4. בדקו את התוצאות',
      body: [
        'קריאה אוטומטית של מסמכים, בכללים או ב-AI, עלולה לטעות: סכום, תאריך, ספק או קטגוריה שגויים, מסמך שפוספס או כפילות. '
          + 'האחריות לבדוק מה תויק ומה נשלח למערכת הנהלת החשבונות, וכן להנהלת החשבונות ולדיווח למס, היא שלך. האפליקציה אינה '
          + 'ייעוץ חשבונאי, מיסויי או משפטי.',
      ],
    },
    {
      h: '5. שירותי צד שלישי',
      body: [
        'האפליקציה עובדת עם שירותים כמו Google, Dropbox, Morning, טלגרם וספקי AI. השימוש בהם כפוף לתנאים שלהם, וכל תשלום '
          + 'שהם גובים (למשל שימוש ב-AI על מפתח API שלך) הוא עליך. איננו אחראים לזמינות שלהם, לשינויים בהם או לפעולותיהם.',
      ],
    },
    {
      h: '6. שימוש מותר',
      body: [
        'אין להשתמש באפליקציה כדי לעבור על החוק, לגשת לחשבונות או לנתונים בלי הרשאה, להפריע לשירות או להעמיס עליו, לבדוק '
          + 'או לעקוף את האבטחה שלו, או לעבד תוכן שאין לך זכות לעבד.',
      ],
    },
    {
      h: '7. זמינות ושינויים',
      body: [
        'אנחנו משתדלים שהאפליקציה תפעל, אבל לא מתחייבים שתפעל ללא הפסקות או שגיאות. אנחנו רשאים לשנות, להשהות או להפסיק את '
          + 'השירות או כל חלק ממנו. אם נתכנן להפסיק את השירות, ננסה לתת הודעה סבירה מראש כדי שתוכלו לייצא את מה שצריך.',
      ],
    },
    {
      h: '8. אין אחריות',
      body: [
        'האפליקציה ניתנת "כמות שהיא" ו"כפי שהיא זמינה", בלי אחריות מכל סוג, מפורשת או משתמעת, כולל התאמה למטרה מסוימת, '
          + 'דיוק ואי-הפרה, ככל שהחוק מתיר.',
      ],
    },
    {
      h: '9. הגבלת אחריות',
      body: [
        'ככל שהחוק מתיר, המפעיל לא יהיה אחראי לנזק עקיף, נלווה או תוצאתי, או לאובדן נתונים, רווחים, או לקנסות מס או הנהלת '
          + 'חשבונות, שנובעים מהשימוש באפליקציה או מהסתמכות על התוצאות שלה.',
      ],
    },
    {
      h: '10. הפסקת השימוש',
      body: [
        'אפשר להפסיק להשתמש באפליקציה בכל רגע ולבקש למחוק את החשבון, כמתואר במדיניות הפרטיות. אנחנו רשאים להשעות או לסגור '
          + 'חשבון שמפר את התנאים או שמסכן את השירות או משתמשים אחרים.',
      ],
    },
    {
      h: '11. קוד פתוח',
      body: [
        'קוד המקור של האפליקציה זמין ברישיון MIT. התנאים האלה חלים על השירות שמופעל בכתובת הזו, לא על שימוש עצמאי בקוד.',
      ],
    },
    {
      h: '12. שינויים בתנאים',
      body: [
        'אנחנו רשאים לעדכן את התנאים. נעדכן את התאריך בראש העמוד, ועל שינויים מהותיים נודיע באפליקציה. המשך השימוש אחרי '
          + 'שינוי מהווה הסכמה לו.',
      ],
    },
    {
      h: '13. דין ושיפוט',
      body: [
        'על התנאים חלים דיני מדינת ישראל, ולבתי המשפט המוסמכים בישראל סמכות השיפוט הבלעדית בכל מחלוקת בעניינם.',
      ],
    },
    {
      h: '14. יצירת קשר',
      body: ['שאלות על התנאים: {contact}.'],
    },
  ],
};

export const LEGAL: Record<LegalDocId, Record<Lang, LegalDoc>> = {
  privacy: { he: PRIVACY_HE, en: PRIVACY_EN },
  terms: { he: TERMS_HE, en: TERMS_EN },
};

/** The sign-in page's English summary, for visitors (and Google's reviewers) who do not read Hebrew. */
export const HOME_EN = {
  title: 'Invoice Collector',
  body:
    'Invoice Collector finds invoices and receipts in your Gmail, reads the vendor, date, amount and VAT, files each '
    + 'document in your Google Drive or Dropbox, and sends the expense to your Morning accounting account. Paper receipts '
    + 'can be uploaded as a photo or sent to a Telegram bot.',
  google:
    'Gmail access is used only to find invoices and receipts, label the messages it has handled and, if you allow it, send an '
    + 'invoice to your accounting inbox address. Google Drive access is used only to save your documents. Your data is never '
    + 'sold or used for advertising. Sign-up is by invitation.',
};
