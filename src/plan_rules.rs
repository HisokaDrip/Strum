//! The patterns of the instant planner, exactly as app/engine/plan.js has them (JavaScript syntax).
//! tests/golden.rs fails if the two ever differ.

/// (job, weight, pattern, flags)
#[rustfmt::skip]
pub const RULES: &[(&str, f64, &str, &str)] = &[
    ("image", 5.0, r#"\b(?:generate|draw|paint|illustrate|render|sketch)\b[^.!?\n]{0,60}\b(?:images?|pictures?|photos?|posters?|logos?|icons?|banners?|thumbnails?|wallpapers?|artworks?|illustrations?|covers?|stickers?|avatars?|sketch(?:es)?|drawings?|paintings?|portraits?|album art|cover art|key art|mascots?|flyers?)\b"#, "i"),
    ("image", 4.0, r#"\b(?:make|create|generate|design|draw|paint|illustrate|render|give me|produce|need|want|add|do)\b[^.!?\n]{0,50}\b(?:images?|pictures?|photos?|posters?|logos?|icons?|banners?|thumbnails?|wallpapers?|artworks?|illustrations?|covers?|stickers?|avatars?|sketch(?:es)?|drawings?|paintings?|portraits?|album art|cover art|key art|mascots?|flyers?)\b"#, "i"),
    ("image", 3.0, r#"\b(?:images?|pictures?|photos?|posters?|logos?|icons?|banners?|thumbnails?|wallpapers?|artworks?|illustrations?|covers?|stickers?|avatars?|sketch(?:es)?|drawings?|paintings?|portraits?|album art|cover art|key art|mascots?|flyers?)\s+(?:of|for|showing|with)\b"#, "i"),
    ("image", 3.0, r#"\b(?:draw|paint|illustrate)\b(?!\s+(?:up|conclusions?))"#, "i"),
    ("image", 2.0, r#"\b(?:logo|poster|thumbnail|wallpaper|illustration|hero (?:image|picture|photo))\b"#, "i"),
    ("edit", 7.0, r#"\b(?:edit|retouch|upscale|crop|recolou?r|restyle|combine|blend|merge|colou?rize|sharpen|touch up)\b[^.!?\n]{0,40}\b(?:(?:images?|pictures?|photos?|posters?|logos?|icons?|banners?|thumbnails?|wallpapers?|artworks?|illustrations?|covers?|stickers?|avatars?|sketch(?:es)?|drawings?|paintings?|portraits?|album art|cover art|key art|mascots?|flyers?)|background|selfies?)\b"#, "i"),
    ("edit", 7.0, r#"\b(?:remove|replace|change|swap|blur)\b[^.!?\n]{0,30}\b(?:background|sky|face|person|people|object|watermark|logo)\b[^.!?\n]{0,30}\b(?:image|picture|photo|this|it)\b"#, "i"),
    ("edit", 6.0, r#"\b(?:make|turn)\b[^.!?\n]{0,20}\b(?:this|the|my)\s+(?:image|picture|photo)\b"#, "i"),
    ("code", 5.0, r#"\b(?:fix|debug|refactor|optimi[sz]e|review|port|convert|explain|clean up|speed up|finish|correct)\b[^.!?\n]{0,40}\b(?:code|script|function|bug|class|component|query|regex|program|app|repo|module|error|test)s?\b"#, "i"),
    ("code", 4.0, r#"\b(?:write|make|create|build|add|code|program|do something with)\b[^.!?\n]{0,40}\b(?:code|script|function|class|api|endpoint|query|regex|unit tests?|cli|bot|scraper|algorithm|backend|database|schema|cron)\b"#, "i"),
    ("code", 3.0, r#"\b(?:python|javascript|typescript|java|kotlin|swift|rust|golang|c\+\+|c#|php|sql|bash|powershell|node(?:\.js)?|react|django|flask|docker|git)\b"#, "i"),
    ("code", 3.0, r#"\b(?:stack ?trace|traceback|exception|compile error|syntax error|segfault|null pointer|this code|the code|my code)\b"#, "i"),
    ("code", 6.0, r#"```|=>|\bdef \w+\(|\bfunction \w*\(|\bconst \w+ =|#include|<\/\w+>"#, ""),
    ("web", 6.0, r#"\b(?:build|make|create|design|code|generate|put)\b[^.!?\n]{0,60}\b(?:web ?sites?|web ?pages?|landing pages?|web ?apps?|home ?pages?|one page|single page|portfolio(?: site| page)?|dashboards?|product pages?|html page|calculator|(?:browser |web )?game|ui|user interface|app screens?)\b"#, "i"),
    ("web", 3.0, r#"\b(?:landing page|web ?site|web ?page|web ?app|product page)\b"#, "i"),
    ("write", 5.0, r#"\b(?:write|draft|rewrite|proofread|compose|polish|word|reword|shorten|translate)\b[^.!?\n]{0,50}\b(?:emails?|captions?|blog|articles?|stor(?:y|ies)|poems?|essays?|letters?|posts?|tweets?|threads?|headlines?|slogans?|taglines?|invit(?:e|es|ation|ations)|messages?|bios?|descriptions?|speech|copy|text|report|cv|resume|cover letter|summary|paragraphs?|notes?|reply|voice ?over|lyrics)\b"#, "i"),
    ("write", 7.0, r#"\b(?:script|screenplay|voice ?over)\b[^.!?\n]{0,20}\b(?:for|about)\b[^.!?\n]{0,40}\b(?:video|reel|short|film|movie|podcast|ad|episode|play)\b|\b(?:video|youtube|reel|shorts?|film|movie|podcast|ad)\s+script\b"#, "i"),
    ("write", 4.0, r#"\btranslate\b"#, "i"),
    ("write", 3.0, r#"\b(?:write|draft)\b"#, "i"),
    ("social", 8.0, r#"\b(?:on|from|across|search|check)\s+(?:x|twitter)\b(?!\s*(?:axis|=))"#, "i"),
    ("social", 7.0, r#"\b(?:what (?:are|is) people (?:saying|tweeting)|trending (?:on|right now|today)|tweets? about)\b"#, "i"),
    ("research", 6.0, r#"\b(?:look up|search (?:the web|online|for)|find out|google|research|fact.?check|latest news|current price|check (?:if|whether|what|the (?:weather|price|news|score)))\b"#, "i"),
    ("research", 4.0, r#"\b(?:latest|newest|today'?s?|right now|this (?:week|month|year)|current(?:ly)?|recent(?:ly)?|news|weather|prices? of|cheapest|best .{0,24} (?:to buy|under)|near me|who won|release date)\b"#, "i"),
    ("media", 6.0, r#"\b(?:summari[sz]e|read|transcribe|extract|go through|explain|what(?:'s| is| does))\b[^.!?\n]{0,40}\b(?:pdfs?|documents?|docs?|recordings?|audio|video|podcast|contract|report|paper|book|screenshots?|spreadsheet|csv|slides?)\b"#, "i"),
    ("think", 5.0, r#"\b(?:solve|prove|calculate|work out|figure out|derive|estimate|how many ways|probability)\b"#, "i"),
    ("think", 4.0, r#"\b(?:plan|strategy|roadmap|itinerary|schedule|budget|compare|analy[sz]e|pros and cons|decide|which (?:is|should)|trade.?offs?|think through|business (?:plan|model)|study plan)\b"#, "i"),
];

/// Where a request is cut into clauses.
#[rustfmt::skip]
pub const CUT: &str = r#"([.!?;]+["')\]]?\s+|\n+|,?\s+(?:and |but )?(?:then|after that|also|next|finally|plus)\s+|,\s+(?:and\s+)?(?=(?:make|create|generate|draw|paint|write|draft|build|fix|check|find|look|search|translate|design|summari[sz]e|plan|put|compare|explain|send|turn|convert|calculate|solve|edit|remove|tell|suggest|list|add|give)\b)|\s+and\s+(?=(?:make|create|generate|draw|paint|write|draft|build|fix|check|find|look|search|translate|design|summari[sz]e|plan|put|compare|explain|send|turn|convert|calculate|solve|edit|remove|tell|suggest|list)\b)|\s+(?=with\s+(?:a|an|some|my|the|\d+)\s+[^.!?\n]{0,24}\b(?:images?|pictures?|photos?|posters?|logos?|illustrations?|banners?)\b)|\s+\.\s+)"#;
