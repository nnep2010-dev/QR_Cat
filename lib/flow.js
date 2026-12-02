// ─────────────────────────────────────────────────────────────
//  EXHIBITION BOT – CONTENT FILE
//  Edit the text, questions and options here. Nothing else
//  needs to change to update the conversation.
//
//  WhatsApp limits:
//    • "buttons": max 3 options, each title ≤ 20 characters
//    • "list":    max 10 options, each title ≤ 24 characters
//    • "text":    visitor types a free answer
//  Do not rename a question "id" during the fair – it is the column name for leads.
// ─────────────────────────────────────────────────────────────

export default {
  // Words that start the flow (case-insensitive). The QR code pre-fills one of these.
  triggerWords: ['catalogue', 'catalog', 'expo', 'brochure'],

  welcome:
    'Welcome to *N N Engineering Products (NNEP)*, Coimbatore 🙏\n' +
    'Manufacturers & exporters of grain cleaning and rice mill machinery.\n\n' +
    'Thank you for visiting our stall. Here is our catalogue 👇',

  // Sent first. File lives in public/files/
  catalogue: { file: 'catalogue.pdf', filename: 'NNEP-Catalogue.pdf' },

  intro: 'Please answer a few quick questions so our team can suggest the right machine for you.',

  questions: [
    {
      id: 'commodity',
      type: 'list',
      text: 'Which product do you want to clean or process?',
      button: 'Choose product',
      options: [
        'Paddy / Rice',
        'Wheat',
        'Maize / Millets',
        'Pulses (Dhal)',
        'Spices / Pepper',
        'Coffee / Cardamom',
        'Oil seeds / Sesame',
        'Nuts / Cashew',
        'Cocopeat',
        'Other',
      ],
    },
    {
      id: 'machine',
      type: 'list',
      text: 'Which machine are you interested in?',
      button: 'Choose machine',
      options: [
        'Grain cleaning machine',
        'Destoner',
        'Grader / Aspirator',
        'Dryer',
        'Par-boiling unit',
        'Conveyor / Elevator',
        'Complete cleaning plant',
        'Not sure – advise me',
      ],
    },
    {
      id: 'capacity',
      type: 'list',
      text: 'What capacity do you need?',
      button: 'Choose capacity',
      options: ['250 kg/hr', '500 kg/hr', '1000 kg/hr', '2000 kg/hr', '3000 kg/hr or more', 'Not sure yet'],
    },
    {
      id: 'timeline',
      type: 'buttons',
      text: 'When are you planning to buy?',
      options: ['Within 3 months', '3 – 6 months', 'Just exploring'],
    },
    {
      id: 'details',
      type: 'text',
      text: 'Please type your *Name, Company and City*\n(for example: Ravi, Sri Murugan Rice Mill, Erode)',
    },
    {
      id: 'followup',
      type: 'buttons',
      text: 'How would you like us to follow up?',
      options: ['Call me', 'Factory visit', 'WhatsApp only'],
    },
  ],

  // Optional brochures for individual machines, offered after the questions.
  // Put each PDF in public/files/ and add a line. Empty [] = skip.
  brochures: [
    // { title: 'Destoner', file: 'destoner.pdf' },
  ],
  brochurePrompt: 'Would you like a detailed brochure for any machine?',

  thankYou:
    'Thank you! 🙏 Our team will contact you soon.\n\n' +
    'Do visit our stall for a live demo.\n' +
    '📞 +91 99439 91015\n🌐 www.nnepindia.com',

  pleaseChoose: 'Please tap one of the options above 👆',

  alreadyDone:
    'Thank you for your interest! Our team has your details and will contact you soon. ' +
    'Type *catalogue* to receive the catalogue again.',
};
