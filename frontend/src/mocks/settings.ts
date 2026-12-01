import type { Localized } from "@/i18n/config";
import type { AiSettingsContent } from "@/types/settings";

/**
 * Example data for Settings → AI & models. The supported model list isn't
 * final — add, remove or rename models here; the page renders whatever is
 * listed. Replace with what the local runtime reports once it's connected.
 * Every language has its own copy; model names, tags and commands are shared.
 */
const runtime: AiSettingsContent["runtime"] = { name: "Ollama", host: "localhost:11434", version: "0.13", connected: true };

const en: AiSettingsContent = {
  runtime,

  explainer: {
    title: "Lumen runs on the AI you install",
    body:
      "Lumen doesn’t host any AI. Every answer, document search and image is made by models running on your own computer. What Lumen knows and how well it answers depends on the models you’ve installed — Lumen adds the rules, prompts and guardrails that turn them into a study partner.",
    points: [
      { title: "Your computer", detail: "Runs the models through Ollama. Nothing is sent to an AI company." },
      { title: "Lumen", detail: "Gives each model its job, its rules and its tools, and checks what goes in and out." },
      { title: "You", detail: "Choose which model does which job, and see exactly what each one is allowed to do." },
    ],
  },

  setup: [
    {
      title: "Run the setup",
      detail:
        "In the Lumen folder, run this and tick the features you want, for example only the chatbot. It downloads only what you tick. Run it again any time to add more.",
      command: "./setup.sh",
    },
    {
      title: "Start Lumen",
      detail: "Starts everything Lumen needs and this website. Run it again after you restart the computer.",
      command: "./start.sh",
    },
    {
      title: "Choose a model",
      detail: "Settings → Models: use the built-in model, add a model that runs in your browser, or connect your own Ollama.",
    },
  ],

  guardrails: [
    {
      id: "always",
      title: "Always on",
      appliesTo: "Every model, every feature",
      icon: "shield",
      rules: [
        { title: "Study-partner instructions", detail: "Every model gets Lumen’s instructions: explain clearly, step by step, at a student’s level." },
        { title: "Your language", detail: "Replies in the language you write in — Khmer or English." },
        { title: "Honest when unsure", detail: "Told to say “I’m not sure” instead of guessing, and to show sources when it has them." },
        { title: "Safety checks", detail: "Messages and replies are checked for harmful content before they’re shown." },
      ],
    },
    {
      id: "documents",
      title: "Documents",
      appliesTo: "Documents (RAG)",
      icon: "rag",
      rules: [
        { title: "Only your selected files", detail: "Answers come from the files you picked in “Answer from”, not the model’s general memory." },
        { title: "Cites the page", detail: "Every claim links to the passage it came from, so you can check it." },
        { title: "Says when it can’t find it", detail: "If the files don’t cover it, Lumen says so and lets you choose general knowledge." },
      ],
    },
    {
      id: "tools",
      title: "Tools",
      appliesTo: "Learning & chat",
      icon: "tool",
      rules: [
        { title: "Allow-list only", detail: "The model can only call the tools listed above — never your files, apps or system." },
        { title: "Web search you can turn off", detail: "Search is on by default in chats; the search words made from your question go online. Turn Search off, or ask to approve each search in Settings → Privacy." },
        { title: "Always visible", detail: "Every tool use is shown in the chat, e.g. “Searched 4 sites”." },
      ],
    },
    {
      id: "images",
      title: "Images",
      appliesTo: "Image generation",
      icon: "image",
      rules: [
        { title: "Prompt check first", detail: "Requests for explicit, violent or hateful images are declined before anything is generated." },
        { title: "No real people", detail: "Won’t make realistic images of real, identifiable people." },
        { title: "Made on this computer", detail: "Images are generated and saved locally." },
      ],
    },
    {
      id: "limits",
      title: "Limits",
      appliesTo: "Every model",
      icon: "sliders",
      rules: [
        { title: "Careful settings per job", detail: "Lower creativity (temperature) for documents and quizzes, a little more for open chat." },
        { title: "Context trimming", detail: "Long chats are trimmed to fit the model’s memory, keeping the most relevant parts." },
        { title: "Reply length cap", detail: "Keeps answers focused and stops runaway generations." },
      ],
    },
  ],
  guardrailNote:
    "These rules come from Lumen, not the model. Different models follow them better or worse — larger models are usually more reliable. Always check important answers.",

  privacy: [
    { feature: "Chat & learning", runsOn: "Your computer", leaves: "Nothing", level: "none" },
    { feature: "Web search", runsOn: "Your computer + the web", leaves: "The search words made from your question, while Search is on (on by default in chats)", level: "some" },
    { feature: "Documents", runsOn: "Your computer", leaves: "Nothing — files and embeddings stay here", level: "none" },
    { feature: "Images", runsOn: "Your computer", leaves: "Nothing", level: "none" },
    { feature: "Account", runsOn: "Lumen", leaves: "Your sign-in details. Chat sync across devices is planned.", level: "planned" },
  ],
};

const km: AiSettingsContent = {
  runtime,

  explainer: {
    title: "Lumen ដំណើរការដោយ AI ដែលអ្នកដំឡើង",
    body:
      "Lumen មិនមាន AI ផ្ទាល់ខ្លួននៅលើម៉ាស៊ីនមេទេ។ រាល់ចម្លើយ ការស្វែងរកឯកសារ និងរូបភាព សុទ្ធតែបង្កើតដោយម៉ូដែលដែលដំណើរការលើកុំព្យូទ័ររបស់អ្នកផ្ទាល់។ អ្វីដែល Lumen ដឹង និងគុណភាពចម្លើយ អាស្រ័យលើម៉ូដែលដែលអ្នកបានដំឡើង — Lumen បន្ថែមច្បាប់ ការណែនាំ (prompts) និងការការពារ ដើម្បីធ្វើឱ្យវាក្លាយជាដៃគូរៀន។",
    points: [
      { title: "កុំព្យូទ័ររបស់អ្នក", detail: "ដំណើរការម៉ូដែលតាមរយៈ Ollama។ គ្មានអ្វីត្រូវបានផ្ញើទៅក្រុមហ៊ុន AI ណាមួយទេ។" },
      { title: "Lumen", detail: "ផ្ដល់ការងារ ច្បាប់ និងឧបករណ៍ដល់ម៉ូដែលនីមួយៗ ហើយពិនិត្យអ្វីដែលចូល និងចេញ។" },
      { title: "អ្នក", detail: "ជ្រើសរើសម៉ូដែលណាធ្វើការងារណា ហើយមើលឃើញច្បាស់ថាម៉ូដែលនីមួយៗអាចធ្វើអ្វីខ្លះ។" },
    ],
  },

  setup: [
    {
      title: "ដំណើរការការដំឡើង",
      detail:
        "ក្នុងថត Lumen ដំណើរការពាក្យបញ្ជានេះ ហើយធីកមុខងារដែលអ្នកចង់បាន ឧទាហរណ៍ មានតែការជជែកប៉ុណ្ណោះ។ វាទាញយកតែអ្វីដែលអ្នកធីក។ ដំណើរការវាម្ដងទៀតនៅពេលណាក៏បាន ដើម្បីបន្ថែម។",
      command: "./setup.sh",
    },
    {
      title: "បើក Lumen",
      detail: "បើកអ្វីៗទាំងអស់ដែល Lumen ត្រូវការ និងគេហទំព័រនេះ។ ដំណើរការវាម្ដងទៀត បន្ទាប់ពីបើកកុំព្យូទ័រឡើងវិញ។",
      command: "./start.sh",
    },
    {
      title: "ជ្រើសម៉ូដែល",
      detail: "ការកំណត់ → ម៉ូដែល៖ ប្រើម៉ូដែលដែលភ្ជាប់មកជាមួយ បន្ថែមម៉ូដែលដែលដំណើរការក្នុងកម្មវិធីរុករក ឬភ្ជាប់ Ollama ផ្ទាល់ខ្លួនរបស់អ្នក។",
    },
  ],

  guardrails: [
    {
      id: "always",
      title: "បើកជានិច្ច",
      appliesTo: "គ្រប់ម៉ូដែល គ្រប់មុខងារ",
      icon: "shield",
      rules: [
        { title: "ការណែនាំជាដៃគូរៀន", detail: "ម៉ូដែលនីមួយៗទទួលការណែនាំពី Lumen៖ ពន្យល់ឱ្យច្បាស់ មួយជំហានម្ដងៗ តាមកម្រិតសិស្ស។" },
        { title: "ភាសារបស់អ្នក", detail: "ឆ្លើយជាភាសាដែលអ្នកសរសេរ — ខ្មែរ ឬអង់គ្លេស។" },
        { title: "ស្មោះត្រង់ពេលមិនច្បាស់", detail: "ត្រូវបានប្រាប់ឱ្យនិយាយថា «ខ្ញុំមិនច្បាស់ទេ» ជំនួសឱ្យការទាយ ហើយបង្ហាញប្រភពពេលមាន។" },
        { title: "ការត្រួតពិនិត្យសុវត្ថិភាព", detail: "សារ និងការឆ្លើយតបត្រូវបានពិនិត្យរកខ្លឹមសារគ្រោះថ្នាក់ មុនពេលបង្ហាញ។" },
      ],
    },
    {
      id: "documents",
      title: "ឯកសារ",
      appliesTo: "ឯកសារ (RAG)",
      icon: "rag",
      rules: [
        { title: "តែឯកសារដែលអ្នកបានជ្រើស", detail: "ចម្លើយមកពីឯកសារដែលអ្នករើសក្នុង «ឆ្លើយពី» មិនមែនពីការចងចាំទូទៅរបស់ម៉ូដែលទេ។" },
        { title: "យោងលេខទំព័រ", detail: "រាល់ការអះអាងភ្ជាប់ទៅផ្នែកដែលវាយកមក ដើម្បីឱ្យអ្នកអាចពិនិត្យបាន។" },
        { title: "ប្រាប់ពេលរកមិនឃើញ", detail: "បើឯកសារមិននិយាយពីរឿងនោះ Lumen នឹងប្រាប់អ្នក ហើយឱ្យអ្នកជ្រើសប្រើចំណេះដឹងទូទៅ។" },
      ],
    },
    {
      id: "tools",
      title: "ឧបករណ៍",
      appliesTo: "ការរៀន និងជជែក",
      icon: "tool",
      rules: [
        { title: "តែឧបករណ៍ក្នុងបញ្ជីអនុញ្ញាត", detail: "ម៉ូដែលអាចហៅបានតែឧបករណ៍ខាងលើប៉ុណ្ណោះ — មិនដែលចូលឯកសារ កម្មវិធី ឬប្រព័ន្ធរបស់អ្នកទេ។" },
        { title: "ការស្វែងរកលើអ៊ីនធឺណិតដែលអ្នកអាចបិទបាន", detail: "Search បើកជាស្រេចនៅក្នុងការជជែក ហើយពាក្យស្វែងរកដែលបង្កើតពីសំណួររបស់អ្នកត្រូវបានផ្ញើទៅលើអ៊ីនធឺណិត។ បិទ Search ឬស្នើឱ្យយល់ព្រមលើការស្វែងរកនីមួយៗ នៅក្នុង ការកំណត់ → ឯកជនភាព។" },
        { title: "មើលឃើញជានិច្ច", detail: "រាល់ការប្រើឧបករណ៍ត្រូវបានបង្ហាញក្នុងការជជែក ឧ. «បានស្វែងរក ៤ គេហទំព័រ»។" },
      ],
    },
    {
      id: "images",
      title: "រូបភាព",
      appliesTo: "បង្កើតរូបភាព",
      icon: "image",
      rules: [
        { title: "ពិនិត្យសំណើជាមុន", detail: "សំណើរូបភាពអាសអាភាស ហិង្សា ឬញុះញង់ស្អប់ ត្រូវបានបដិសេធ មុនពេលបង្កើតអ្វីទាំងអស់។" },
        { title: "គ្មានមនុស្សពិត", detail: "មិនបង្កើតរូបភាពស្រដៀងមនុស្សពិត ដែលអាចស្គាល់មុខបានទេ។" },
        { title: "បង្កើតលើកុំព្យូទ័រនេះ", detail: "រូបភាពត្រូវបានបង្កើត និងរក្សាទុកក្នុងម៉ាស៊ីន។" },
      ],
    },
    {
      id: "limits",
      title: "ដែនកំណត់",
      appliesTo: "គ្រប់ម៉ូដែល",
      icon: "sliders",
      rules: [
        { title: "ការកំណត់ប្រុងប្រយ័ត្នតាមការងារ", detail: "ភាពច្នៃប្រឌិត (temperature) ទាបសម្រាប់ឯកសារ និងកម្រងសំណួរ ខ្ពស់បន្តិចសម្រាប់ការជជែកសេរី។" },
        { title: "កាត់បន្ថយបរិបទ", detail: "ការជជែកវែងៗត្រូវបានកាត់ឱ្យសមនឹងការចងចាំរបស់ម៉ូដែល ដោយរក្សាផ្នែកសំខាន់បំផុត។" },
        { title: "កំណត់ប្រវែងចម្លើយ", detail: "ធ្វើឱ្យចម្លើយផ្ដោតលើចំណុច និងបញ្ឈប់ការបង្កើតអត្ថបទដែលវែងគ្មានទីបញ្ចប់។" },
      ],
    },
  ],
  guardrailNote:
    "ច្បាប់ទាំងនេះមកពី Lumen មិនមែនពីម៉ូដែលទេ។ ម៉ូដែលផ្សេងៗគ្នាធ្វើតាមវាបានល្អ ឬមិនសូវល្អ — ម៉ូដែលធំៗជាធម្មតាគួរឱ្យទុកចិត្តជាង។ សូមពិនិត្យចម្លើយសំខាន់ៗជានិច្ច។",

  privacy: [
    { feature: "ជជែក និងការរៀន", runsOn: "កុំព្យូទ័ររបស់អ្នក", leaves: "គ្មានអ្វីទេ", level: "none" },
    { feature: "ស្វែងរកលើអ៊ីនធឺណិត", runsOn: "កុំព្យូទ័ររបស់អ្នក + អ៊ីនធឺណិត", leaves: "ពាក្យស្វែងរកដែលបង្កើតពីសំណួររបស់អ្នក ពេល Search បើក (បើកជាស្រេចនៅក្នុងការជជែក)", level: "some" },
    { feature: "ឯកសារ", runsOn: "កុំព្យូទ័ររបស់អ្នក", leaves: "គ្មានអ្វីទេ — ឯកសារ និង embeddings នៅទីនេះ", level: "none" },
    { feature: "រូបភាព", runsOn: "កុំព្យូទ័ររបស់អ្នក", leaves: "គ្មានអ្វីទេ", level: "none" },
    { feature: "គណនី", runsOn: "Lumen", leaves: "ព័ត៌មានចូលគណនីរបស់អ្នក។ ការធ្វើសមកាលកម្មការជជែករវាងឧបករណ៍ កំពុងគ្រោងទុក។", level: "planned" },
  ],
};

export const mockAiSettings: Localized<AiSettingsContent> = { en, km };
