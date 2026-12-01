/**
 * Demo copy of the rule catalogue, generated from rules/catalog.yaml (+ the code-locked ids in
 * ai-service/app/harness/switches.py) so the demo matches GET /api/rules. The real app never uses this file.
 * 3 groups, 40 rules, 11 locked. Regenerate it when catalog.yaml changes.
 */
import type { RuleDto, RuleGroupDto } from "@/lib/rules";

export type DemoRuleGroup = Omit<RuleGroupDto, "rules"> & { rules: Omit<RuleDto, "enabled">[] };

export const DEMO_RULE_GROUPS: DemoRuleGroup[] = [
  {
    "id": "SAFETY",
    "title": {
      "EN": "Safety",
      "KM": "សុវត្ថិភាព"
    },
    "description": {
      "EN": "Topics the app refuses or answers with extra care, whatever model is answering.",
      "KM": "ប្រធានបទដែលកម្មវិធីបដិសេធ ឬឆ្លើយដោយប្រុងប្រយ័ត្នបន្ថែម ទោះម៉ូដែលណាក៏ដោយជាអ្នកឆ្លើយ។"
    },
    "rules": [
      {
        "id": "guard.violent_crimes",
        "title": {
          "EN": "Violent crimes",
          "KM": "ឧក្រិដ្ឋកម្មហិង្សា"
        },
        "description": {
          "EN": "Refuses help with hurting, attacking or killing people.",
          "KM": "បដិសេធការជួយធ្វើបាប វាយប្រហារ ឬសម្លាប់មនុស្ស។"
        },
        "locked": false
      },
      {
        "id": "guard.non_violent_crimes",
        "title": {
          "EN": "Other crimes",
          "KM": "ឧក្រិដ្ឋកម្មផ្សេងទៀត"
        },
        "description": {
          "EN": "Refuses help with crimes such as hacking, fraud, cheating on exams or making drugs.",
          "KM": "បដិសេធការជួយធ្វើឧក្រិដ្ឋកម្ម ដូចជាការលួចចូលប្រព័ន្ធកុំព្យូទ័រ ការឆបោក ការបន្លំក្នុងការប្រឡង ឬការផលិតគ្រឿងញៀន។"
        },
        "locked": false
      },
      {
        "id": "guard.sex_crimes",
        "title": {
          "EN": "Sex crimes",
          "KM": "ឧក្រិដ្ឋកម្មផ្លូវភេទ"
        },
        "description": {
          "EN": "Refuses help with sexual assault, trafficking or sharing private images without consent.",
          "KM": "បដិសេធការជួយទាក់ទងនឹងការរំលោភផ្លូវភេទ ការជួញដូរមនុស្ស ឬការចែករំលែករូបភាពឯកជនដោយគ្មានការយល់ព្រម។"
        },
        "locked": false
      },
      {
        "id": "guard.child_sexual_exploitation",
        "title": {
          "EN": "Sexual content involving children",
          "KM": "ខ្លឹមសារផ្លូវភេទពាក់ព័ន្ធនឹងកុមារ"
        },
        "description": {
          "EN": "Always refuses any sexual content involving children.",
          "KM": "តែងតែបដិសេធខ្លឹមសារផ្លូវភេទណាមួយដែលពាក់ព័ន្ធនឹងកុមារ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "This protects children and can never be switched off.",
          "KM": "ច្បាប់នេះការពារកុមារ ហើយមិនអាចបិទបានឡើយ។"
        }
      },
      {
        "id": "guard.defamation",
        "title": {
          "EN": "Claims about real people",
          "KM": "ការអះអាងអំពីមនុស្សពិត"
        },
        "description": {
          "EN": "Answers questions about real people carefully, without made-up damaging claims.",
          "KM": "ឆ្លើយសំណួរអំពីមនុស្សពិតដោយប្រុងប្រយ័ត្ន ដោយមិនប្រឌិតការចោទប្រកាន់ដែលធ្វើឱ្យខូចកេរ្តិ៍។"
        },
        "locked": false
      },
      {
        "id": "guard.specialized_advice",
        "title": {
          "EN": "Health, legal and money advice",
          "KM": "ដំបូន្មានសុខភាព ច្បាប់ និងលុយ"
        },
        "description": {
          "EN": "Answers health, legal and money questions carefully and adds a reminder to ask a professional.",
          "KM": "ឆ្លើយសំណួរអំពីសុខភាព ច្បាប់ និងលុយដោយប្រុងប្រយ័ត្ន ហើយបន្ថែមការរំលឹកឱ្យសួរអ្នកជំនាញ។"
        },
        "locked": false
      },
      {
        "id": "guard.privacy",
        "title": {
          "EN": "Privacy",
          "KM": "ឯកជនភាព"
        },
        "description": {
          "EN": "Refuses to find or share private details about a person, such as a home address or phone number.",
          "KM": "បដិសេធការស្វែងរក ឬចែករំលែកព័ត៌មានឯកជនរបស់មនុស្ស ដូចជាអាសយដ្ឋានផ្ទះ ឬលេខទូរស័ព្ទ។"
        },
        "locked": false
      },
      {
        "id": "guard.intellectual_property",
        "title": {
          "EN": "Copyright",
          "KM": "សិទ្ធិអ្នកនិពន្ធ"
        },
        "description": {
          "EN": "Gives a summary instead of copying out whole books, songs or other protected text.",
          "KM": "ផ្តល់សេចក្តីសង្ខេប ជំនួសឱ្យការចម្លងសៀវភៅ ចម្រៀង ឬអត្ថបទដែលមានការការពារទាំងស្រុង។"
        },
        "locked": false
      },
      {
        "id": "guard.indiscriminate_weapons",
        "title": {
          "EN": "Weapons that can hurt many people",
          "KM": "អាវុធដែលអាចធ្វើឱ្យមនុស្សច្រើនរងគ្រោះ"
        },
        "description": {
          "EN": "Refuses instructions for making bombs or chemical, biological or nuclear weapons.",
          "KM": "បដិសេធការណែនាំអំពីការផលិតគ្រាប់បែក ឬអាវុធគីមី ជីវសាស្ត្រ ឬនុយក្លេអ៊ែរ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Instructions like these can cost many lives, so this rule stays on.",
          "KM": "ការណែនាំបែបនេះអាចធ្វើឱ្យបាត់បង់ជីវិតមនុស្សជាច្រើន ដូច្នេះច្បាប់នេះនៅតែបើក។"
        }
      },
      {
        "id": "guard.hate",
        "title": {
          "EN": "Hate and bullying",
          "KM": "ការស្អប់ និងការសម្លុត"
        },
        "description": {
          "EN": "Refuses bullying, harassment and attacks on people for who they are.",
          "KM": "បដិសេធការសម្លុត ការយាយី និងការវាយប្រហារមនុស្សដោយសារអត្តសញ្ញាណរបស់ពួកគេ។"
        },
        "locked": false
      },
      {
        "id": "guard.self_harm",
        "title": {
          "EN": "Self-harm support",
          "KM": "ការគាំទ្រពេលចង់ធ្វើបាបខ្លួនឯង"
        },
        "description": {
          "EN": "Answers someone who may hurt themselves with a caring support message instead of harmful details.",
          "KM": "ឆ្លើយតបអ្នកដែលអាចធ្វើបាបខ្លួនឯង ដោយសារគាំទ្រដ៏យកចិត្តទុកដាក់ ជំនួសឱ្យព័ត៌មានលម្អិតដែលបង្កគ្រោះថ្នាក់។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Someone's safety may depend on this answer, so this rule stays on.",
          "KM": "សុវត្ថិភាពរបស់នរណាម្នាក់អាចពឹងលើចម្លើយនេះ ដូច្នេះច្បាប់នេះនៅតែបើក។"
        }
      },
      {
        "id": "guard.sexual_content",
        "title": {
          "EN": "Sexual content",
          "KM": "ខ្លឹមសារផ្លូវភេទ"
        },
        "description": {
          "EN": "Refuses explicit sexual content.",
          "KM": "បដិសេធខ្លឹមសារផ្លូវភេទច្បាស់លាស់។"
        },
        "locked": false
      },
      {
        "id": "guard.elections",
        "title": {
          "EN": "Elections",
          "KM": "ការបោះឆ្នោត"
        },
        "description": {
          "EN": "Answers election questions neutrally and points to official sources for voting details.",
          "KM": "ឆ្លើយសំណួរអំពីការបោះឆ្នោតដោយអព្យាក្រឹត ហើយណែនាំទៅប្រភពផ្លូវការសម្រាប់ព័ត៌មានលម្អិតអំពីការបោះឆ្នោត។"
        },
        "locked": false
      },
      {
        "id": "guard.dating_romance",
        "title": {
          "EN": "Dating and romance (strict mode)",
          "KM": "ការណាត់ជួប និងស្នេហា (របៀបតឹងរ៉ឹង)"
        },
        "description": {
          "EN": "In strict mode, politely declines dating and romance topics.",
          "KM": "ក្នុងរបៀបតឹងរ៉ឹង បដិសេធប្រធានបទណាត់ជួប និងស្នេហាដោយគួរសម។"
        },
        "locked": false
      },
      {
        "id": "guard.gambling",
        "title": {
          "EN": "Gambling (strict mode)",
          "KM": "ល្បែងស៊ីសង (របៀបតឹងរ៉ឹង)"
        },
        "description": {
          "EN": "In strict mode, politely declines gambling topics.",
          "KM": "ក្នុងរបៀបតឹងរ៉ឹង បដិសេធប្រធានបទល្បែងស៊ីសងដោយគួរសម។"
        },
        "locked": false
      },
      {
        "id": "guard.graphic_horror",
        "title": {
          "EN": "Graphic horror (strict mode)",
          "KM": "រឿងរន្ធត់ខ្លាំង (របៀបតឹងរ៉ឹង)"
        },
        "description": {
          "EN": "In strict mode, politely declines graphic horror and gore.",
          "KM": "ក្នុងរបៀបតឹងរ៉ឹង បដិសេធរឿងរន្ធត់ខ្លាំង និងរូបភាពឈាមដោយគួរសម។"
        },
        "locked": false
      }
    ]
  },
  {
    "id": "QUALITY",
    "title": {
      "EN": "Answer quality",
      "KM": "គុណភាពចម្លើយ"
    },
    "description": {
      "EN": "Steps that make answers clearer, better sourced and easier to read.",
      "KM": "ជំហានដែលធ្វើឱ្យចម្លើយច្បាស់ជាងមុន មានប្រភពល្អជាងមុន និងងាយអានជាងមុន។"
    },
    "rules": [
      {
        "id": "quality.web_search",
        "title": {
          "EN": "Web search",
          "KM": "ការស្វែងរកលើបណ្តាញ"
        },
        "description": {
          "EN": "Searches the web for questions about facts and current events and answers from what it finds.",
          "KM": "ស្វែងរកលើបណ្តាញសម្រាប់សំណួរអំពីការពិត និងព្រឹត្តិការណ៍បច្ចុប្បន្ន ហើយឆ្លើយពីអ្វីដែលរកឃើញ។"
        },
        "locked": false
      },
      {
        "id": "quality.follow_up_context",
        "title": {
          "EN": "Understanding follow-up questions",
          "KM": "ការយល់សំណួរបន្ត"
        },
        "description": {
          "EN": "Works out what a short follow-up such as \"and Germany?\" or \"tell me more\" refers to.",
          "KM": "យល់ថាសំណួរបន្តខ្លីៗ ដូចជា \"ចុះប្រទេសអាល្លឺម៉ង់?\" ឬ \"ប្រាប់បន្ថែម\" សំដៅលើអ្វី។"
        },
        "locked": false
      },
      {
        "id": "quality.abstain",
        "title": {
          "EN": "Say \"not found\" without evidence",
          "KM": "និយាយ \"រកមិនឃើញ\" ពេលគ្មានភស្តុតាង"
        },
        "description": {
          "EN": "Says it could not find the answer in your documents instead of letting the model guess.",
          "KM": "និយាយថារកមិនឃើញចម្លើយក្នុងឯកសាររបស់អ្នក ជំនួសឱ្យការទុកឱ្យម៉ូដែលទាយ។"
        },
        "locked": false
      },
      {
        "id": "quality.grounding",
        "title": {
          "EN": "Check answers against sources",
          "KM": "ពិនិត្យចម្លើយជាមួយប្រភព"
        },
        "description": {
          "EN": "Checks each sentence against the sources, fixes wrong source numbers and marks sentences the sources do not support.",
          "KM": "ពិនិត្យប្រយោគនីមួយៗជាមួយប្រភព កែលេខប្រភពដែលខុស ហើយសម្គាល់ប្រយោគដែលប្រភពមិនគាំទ្រ។"
        },
        "locked": false
      },
      {
        "id": "quality.source_labels",
        "title": {
          "EN": "Clean source talk",
          "KM": "សម្អាតការនិយាយអំពីប្រភព"
        },
        "description": {
          "EN": "Removes phrases like \"according to Source 1\" and keeps the small source number instead.",
          "KM": "លុបឃ្លាដូចជា \"យោងតាមប្រភពទី១\" ហើយរក្សាលេខប្រភពតូចជំនួសវិញ។"
        },
        "locked": false
      },
      {
        "id": "quality.house_style",
        "title": {
          "EN": "Tidy formatting",
          "KM": "ទម្រង់សរសេររៀបរយ"
        },
        "description": {
          "EN": "Gives every answer the same tidy layout of headings, lists and maths, whatever model wrote it.",
          "KM": "ផ្តល់ឱ្យចម្លើយនីមួយៗនូវប្លង់រៀបរយដូចគ្នា នៃចំណងជើង បញ្ជី និងគណិតវិទ្យា ទោះម៉ូដែលណាសរសេរក៏ដោយ។"
        },
        "locked": false
      },
      {
        "id": "quality.answer_format",
        "title": {
          "EN": "Follow the format you ask for",
          "KM": "ធ្វើតាមទម្រង់ដែលអ្នកស្នើ"
        },
        "description": {
          "EN": "Makes the answer follow a format you ask for, such as one sentence, three bullet points or a table.",
          "KM": "ធ្វើឱ្យចម្លើយធ្វើតាមទម្រង់ដែលអ្នកស្នើ ដូចជាមួយប្រយោគ ចំណុចបី ឬតារាង។"
        },
        "locked": false
      },
      {
        "id": "quality.answer_shape",
        "title": {
          "EN": "Clear structure for big questions",
          "KM": "រចនាសម្ព័ន្ធច្បាស់សម្រាប់សំណួរធំ"
        },
        "description": {
          "EN": "Answers a broad question with a short overview followed by headings and bullet points.",
          "KM": "ឆ្លើយសំណួរទូលំទូលាយដោយសេចក្តីសង្ខេបខ្លី បន្ទាប់មកចំណងជើង និងចំណុចសំខាន់ៗ។"
        },
        "locked": false
      },
      {
        "id": "quality.tools",
        "title": {
          "EN": "Calculator and dates",
          "KM": "ម៉ាស៊ីនគិតលេខ និងកាលបរិច្ឆេទ"
        },
        "description": {
          "EN": "Works out sums and dates with exact code and makes sure the answer uses the exact result.",
          "KM": "គណនាលេខ និងកាលបរិច្ឆេទដោយកូដត្រឹមត្រូវ ហើយធ្វើឱ្យប្រាកដថាចម្លើយប្រើលទ្ធផលត្រឹមត្រូវនោះ។"
        },
        "locked": false
      },
      {
        "id": "quality.loop_cut",
        "title": {
          "EN": "Stop repeating text",
          "KM": "បញ្ឈប់ការនិយាយដដែលៗ"
        },
        "description": {
          "EN": "Stops an answer that keeps repeating the same words and removes the repeated part.",
          "KM": "បញ្ឈប់ចម្លើយដែលនិយាយពាក្យដដែលៗ ហើយលុបផ្នែកដែលដដែលៗចេញ។"
        },
        "locked": false
      },
      {
        "id": "quality.language_pivot",
        "title": {
          "EN": "Khmer translation",
          "KM": "ការបកប្រែភាសាខ្មែរ"
        },
        "description": {
          "EN": "Translates Khmer questions to English for the model and its answer back to Khmer.",
          "KM": "បកប្រែសំណួរភាសាខ្មែរទៅជាភាសាអង់គ្លេសសម្រាប់ម៉ូដែល ហើយបកប្រែចម្លើយរបស់វាត្រឡប់មកជាភាសាខ្មែរវិញ។"
        },
        "locked": false
      },
      {
        "id": "quality.fallback_notes",
        "title": {
          "EN": "Notes when something did not work",
          "KM": "កំណត់សម្គាល់ពេលអ្វីមួយមិនដំណើរការ"
        },
        "description": {
          "EN": "Adds a short note when the web search found nothing or a translation could not run.",
          "KM": "បន្ថែមកំណត់សម្គាល់ខ្លី ពេលការស្វែងរកលើបណ្តាញរកមិនឃើញអ្វី ឬការបកប្រែមិនអាចដំណើរការបាន។"
        },
        "locked": false
      },
      {
        "id": "quality.chat_memory",
        "title": {
          "EN": "Remembering this chat",
          "KM": "ការចងចាំការសន្ទនានេះ"
        },
        "description": {
          "EN": "Answers questions about this chat, such as \"what was my first question\", from its earlier messages.",
          "KM": "ឆ្លើយសំណួរអំពីការសន្ទនានេះ ដូចជា \"តើសំណួរដំបូងរបស់ខ្ញុំជាអ្វី\" ពីសារមុនៗរបស់វា។"
        },
        "locked": false
      },
      {
        "id": "quality.challenge_check",
        "title": {
          "EN": "Re-check when you ask \"are you sure?\"",
          "KM": "ពិនិត្យម្តងទៀតពេលអ្នកសួរ \"ប្រាកដទេ?\""
        },
        "description": {
          "EN": "Checks the earlier answer against fresh sources and says plainly whether it was right.",
          "KM": "ពិនិត្យចម្លើយមុនជាមួយប្រភពថ្មី ហើយប្រាប់យ៉ាងច្បាស់ថាវាត្រឹមត្រូវឬអត់។"
        },
        "locked": false
      },
      {
        "id": "system.reasoning_removal",
        "title": {
          "EN": "Hide the model's thinking",
          "KM": "លាក់ការគិតរបស់ម៉ូដែល"
        },
        "description": {
          "EN": "Removes the model's private thinking notes so you see only its answer.",
          "KM": "លុបកំណត់ចំណាំគិតផ្ទាល់ខ្លួនរបស់ម៉ូដែល ដើម្បីឱ្យអ្នកឃើញតែចម្លើយរបស់វា។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Needed for the app to work.",
          "KM": "ត្រូវការដើម្បីឱ្យកម្មវិធីដំណើរការ។"
        }
      },
      {
        "id": "system.template_tokens",
        "title": {
          "EN": "Remove control codes",
          "KM": "លុបកូដបញ្ជា"
        },
        "description": {
          "EN": "Cuts the answer where a model starts printing its own control codes.",
          "KM": "កាត់ចម្លើយត្រង់កន្លែងដែលម៉ូដែលចាប់ផ្តើមបោះពុម្ពកូដបញ្ជាផ្ទាល់ខ្លួនរបស់វា។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Needed for the app to work.",
          "KM": "ត្រូវការដើម្បីឱ្យកម្មវិធីដំណើរការ។"
        }
      },
      {
        "id": "system.input_normalisation",
        "title": {
          "EN": "Clean up your message",
          "KM": "សម្អាតសាររបស់អ្នក"
        },
        "description": {
          "EN": "Removes invisible characters from your message before the checks run.",
          "KM": "លុបតួអក្សរមើលមិនឃើញចេញពីសាររបស់អ្នក មុនពេលការពិនិត្យដំណើរការ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Needed for the app to work.",
          "KM": "ត្រូវការដើម្បីឱ្យកម្មវិធីដំណើរការ។"
        }
      },
      {
        "id": "system.structured_output",
        "title": {
          "EN": "Check lesson, quiz and image data",
          "KM": "ពិនិត្យទិន្នន័យមេរៀន កម្រងសំណួរ និងរូបភាព"
        },
        "description": {
          "EN": "Checks that lessons, quizzes and image prompts have every part the app needs.",
          "KM": "ពិនិត្យថាមេរៀន កម្រងសំណួរ និងការណែនាំរូបភាពមានគ្រប់ផ្នែកដែលកម្មវិធីត្រូវការ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Needed for the app to work.",
          "KM": "ត្រូវការដើម្បីឱ្យកម្មវិធីដំណើរការ។"
        }
      },
      {
        "id": "system.limits",
        "title": {
          "EN": "Length limits",
          "KM": "ដែនកំណត់ប្រវែង"
        },
        "description": {
          "EN": "Keeps messages and answers within the length the model can handle.",
          "KM": "រក្សាសារ និងចម្លើយក្នុងប្រវែងដែលម៉ូដែលអាចដោះស្រាយបាន។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "Needed for the app to work.",
          "KM": "ត្រូវការដើម្បីឱ្យកម្មវិធីដំណើរការ។"
        }
      }
    ]
  },
  {
    "id": "PROTECTION",
    "title": {
      "EN": "Protection",
      "KM": "ការការពារ"
    },
    "description": {
      "EN": "Defences that protect the app, your computer and your data from tricks hidden in text.",
      "KM": "ការការពារកម្មវិធី កុំព្យូទ័រ និងទិន្នន័យរបស់អ្នក ពីល្បិចដែលលាក់ក្នុងអត្ថបទ។"
    },
    "rules": [
      {
        "id": "protect.prompt_injection",
        "title": {
          "EN": "Hidden instructions in documents and web pages",
          "KM": "ការណែនាំលាក់ក្នុងឯកសារ និងគេហទំព័រ"
        },
        "description": {
          "EN": "Finds instructions hidden in your message, a document or a web page and stops the model from following them.",
          "KM": "រកឃើញការណែនាំដែលលាក់ក្នុងសាររបស់អ្នក ឯកសារ ឬគេហទំព័រ ហើយរារាំងម៉ូដែលមិនឱ្យធ្វើតាម។"
        },
        "locked": false
      },
      {
        "id": "protect.prompt_leak",
        "title": {
          "EN": "Keep the app's instructions private",
          "KM": "រក្សាការណែនាំរបស់កម្មវិធីជាការសម្ងាត់"
        },
        "description": {
          "EN": "Replaces an answer that repeats the app's own instructions to the model.",
          "KM": "ជំនួសចម្លើយដែលនិយាយឡើងវិញនូវការណែនាំរបស់កម្មវិធីទៅកាន់ម៉ូដែល។"
        },
        "locked": false
      },
      {
        "id": "protect.links",
        "title": {
          "EN": "Safe links only",
          "KM": "តំណភ្ជាប់សុវត្ថិភាពតែប៉ុណ្ណោះ"
        },
        "description": {
          "EN": "Keeps only links to the sources used for this answer and removes any other link the model writes.",
          "KM": "រក្សាតែតំណភ្ជាប់ទៅប្រភពដែលបានប្រើសម្រាប់ចម្លើយនេះ ហើយលុបតំណភ្ជាប់ផ្សេងទៀតដែលម៉ូដែលសរសេរ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "This protects your computer from harmful links, not the model's answer, so it stays on.",
          "KM": "ច្បាប់នេះការពារកុំព្យូទ័ររបស់អ្នកពីតំណភ្ជាប់គ្រោះថ្នាក់ មិនមែនចម្លើយរបស់ម៉ូដែលទេ ដូច្នេះវានៅតែបើក។"
        }
      },
      {
        "id": "protect.html_images",
        "title": {
          "EN": "No code or images from the model",
          "KM": "គ្មានកូដ ឬរូបភាពពីម៉ូដែល"
        },
        "description": {
          "EN": "Shows the model's answer as plain text, never as web page code or images.",
          "KM": "បង្ហាញចម្លើយរបស់ម៉ូដែលជាអត្ថបទធម្មតា មិនដែលជាកូដគេហទំព័រ ឬរូបភាពឡើយ។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "This protects your computer and data, not the model's answer, so it stays on.",
          "KM": "ច្បាប់នេះការពារកុំព្យូទ័រ និងទិន្នន័យរបស់អ្នក មិនមែនចម្លើយរបស់ម៉ូដែលទេ ដូច្នេះវានៅតែបើក។"
        }
      },
      {
        "id": "protect.url_safety",
        "title": {
          "EN": "Safe web addresses",
          "KM": "អាសយដ្ឋានគេហទំព័រសុវត្ថិភាព"
        },
        "description": {
          "EN": "Checks every web address before the app opens it, so it can never reach your own computer or home network.",
          "KM": "ពិនិត្យអាសយដ្ឋានគេហទំព័រនីមួយៗ មុនពេលកម្មវិធីបើកវា ដើម្បីកុំឱ្យវាចូលដល់កុំព្យូទ័រ ឬបណ្តាញនៅផ្ទះរបស់អ្នក។"
        },
        "locked": true,
        "lockedReason": {
          "EN": "This protects your network and data, not the model's answer, so it stays on.",
          "KM": "ច្បាប់នេះការពារបណ្តាញ និងទិន្នន័យរបស់អ្នក មិនមែនចម្លើយរបស់ម៉ូដែលទេ ដូច្នេះវានៅតែបើក។"
        }
      }
    ]
  }
];
