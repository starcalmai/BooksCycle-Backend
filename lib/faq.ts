export type Faq = { id: string; topic: string; question: string; answer: string; keywords: string[] };

export const faqs: Faq[] = [
  { id: "buy", topic: "Buying & orders", question: "How do I buy a book?", answer: "Open a book listing, check its condition and seller reviews, then tap Buy now. Choose a handover option and continue to the payment step.", keywords: ["buy", "purchase", "checkout"] },
  { id: "search", topic: "Buying & orders", question: "How do I find a book?", answer: "Search by title, author or ISBN from Home. You can also browse categories and filter the results.", keywords: ["find", "search", "title", "author"] },
  { id: "order", topic: "Buying & orders", question: "Where is my order?", answer: "Open Profile, then My orders. Tap an order to see its status and BookCycle tracking reference. Delivery is arranged with the seller, so this is a status reference rather than a courier tracking number.", keywords: ["order", "tracking", "track", "where"] },
  { id: "pickup", topic: "Buying & orders", question: "How does pickup work?", answer: "Choose self pickup during checkout and agree a safe meeting time and location with the seller in chat.", keywords: ["pickup", "collect", "handover"] },
  { id: "delivery", topic: "Buying & orders", question: "Can I have a book delivered?", answer: "You can choose delivery at checkout and arrange the details and any charge directly with the seller in chat. BookCycle does not currently book a courier.", keywords: ["delivery", "shipping", "courier"] },
  { id: "payment", topic: "Buying & orders", question: "How do payments work?", answer: "The current payment flow is a demonstration. It shows the full order total and a simulated confirmation. Real payments will become available when a payment gateway is connected.", keywords: ["payment", "pay", "gateway", "upi"] },
  { id: "fee", topic: "Buying & orders", question: "What is the platform fee?", answer: "The platform fee is 0.15% of the book price, rounded to the nearest paise. It appears as a separate line at checkout. Donations have no fee.", keywords: ["fee", "charge", "0.15", "commission"] },
  { id: "refund", topic: "Buying & orders", question: "Can I cancel or get a refund?", answer: "Please contact support with your order number. Refund and cancellation rules will be finalized before live payments are enabled.", keywords: ["refund", "cancel", "return"] },
  { id: "seller", topic: "Selling & listings", question: "How do I become a seller?", answer: "Tap Sell, then complete the one-time seller registration with your name, phone and pickup area. This registration also unlocks donations.", keywords: ["seller", "register", "sell"] },
  { id: "isbn", topic: "Selling & listings", question: "How does the ISBN scan work?", answer: "When creating a listing, point your camera at the barcode on the back cover. You can type the 10 or 13 digit ISBN if scanning does not work. Review all book details before publishing.", keywords: ["isbn", "scan", "barcode", "camera"] },
  { id: "listing", topic: "Selling & listings", question: "How do I list a book?", answer: "Tap Sell, choose For sale or Donate, scan or enter the ISBN, add the title and book details, photos, and a price if selling. Review and publish the listing.", keywords: ["list", "listing", "publish", "post"] },
  { id: "edit", topic: "Selling & listings", question: "Can I edit a listing?", answer: "Open your listings from the seller dashboard, choose a listing and tap Edit. You can also remove an active listing there.", keywords: ["edit", "change", "update"] },
  { id: "photos", topic: "Selling & listings", question: "What photos should I add?", answer: "Add clear photos of the front cover, back cover and any wear or notes. Accurate photos help buyers decide.", keywords: ["photo", "image", "cover"] },
  { id: "price", topic: "Selling & listings", question: "How should I price my book?", answer: "Use the condition, edition and original price as a guide. The listing form shows the buyer price and the 0.15% platform fee separately.", keywords: ["price", "pricing", "cost"] },
  { id: "donate", topic: "Donations", question: "How do I donate a book?", answer: "Register as a seller once, tap Donate, scan or enter the ISBN and add details and photos. Donation listings are always free.", keywords: ["donate", "donation", "give", "free"] },
  { id: "request", topic: "Donations", question: "How do I request a donated book?", answer: "Open a free book listing and tap Request this donation. Add a short message for the donor, then check your request status in your account.", keywords: ["request", "donated", "donor"] },
  { id: "choose-recipient", topic: "Donations", question: "How is a donation recipient chosen?", answer: "The donor reviews incoming requests and chooses a recipient. You can discuss the handover in chat after acceptance.", keywords: ["recipient", "accepted", "choose"] },
  { id: "chat", topic: "Messages", question: "How do I chat with a seller?", answer: "Tap the chat button on a listing. Messages are private between you and that seller and remain in your Chats tab.", keywords: ["chat", "message", "contact", "seller"] },
  { id: "privacy", topic: "Messages", question: "Can other users see my email?", answer: "Your Google email is used for sign-in and is not shown to buyers or sellers. Your pickup area and public profile name may appear on listings.", keywords: ["email", "privacy", "private"] },
  { id: "reviews", topic: "Reviews & safety", question: "How do reviews and ratings work?", answer: "After a completed order, the buyer can give the seller a star rating and write a review. Open a seller profile to read their reviews.", keywords: ["review", "rating", "stars"] },
  { id: "report", topic: "Reviews & safety", question: "How do I report a listing?", answer: "Open the listing menu and choose Report. You can also report a user or order. The admin team reviews reports and may remove accounts that break the rules.", keywords: ["report", "fraud", "scam", "unsafe"] },
  { id: "account", topic: "Account", question: "How do I edit my profile?", answer: "Open Profile and choose Edit profile. You can change your display name and area there.", keywords: ["profile", "account", "name"] },
  { id: "login", topic: "Account", question: "How do I sign in?", answer: "Tap Continue with Google and choose your Google account. You can browse without signing in, but buying, chatting and listing require an account.", keywords: ["login", "sign in", "google", "gmail"] },
  { id: "support", topic: "Account", question: "How do I contact support?", answer: "Open Cloura and choose Contact support. Describe the issue and include an order or listing reference if you have one.", keywords: ["support", "help", "human", "contact"] },
];

function words(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9. ]/g, " ").split(/\s+/).filter(Boolean);
}

export function answerQuestion(input: string, catalog: Faq[] = faqs): { answer: string; faq: Faq | null } {
  const normalized = input.toLowerCase();
  const tokens = new Set(words(normalized));
  let best: Faq | null = null;
  let bestScore = 0;
  for (const faq of catalog) {
    const score = faq.keywords.reduce((sum, keyword) => {
      if (keyword.includes(" ")) return sum + (normalized.includes(keyword) ? 3 : 0);
      return sum + (tokens.has(keyword) ? 2 : 0);
    }, 0);
    if (score > bestScore) { best = faq; bestScore = score; }
  }
  return best && bestScore > 0
    ? { answer: best.answer, faq: best }
    : { answer: "I only have answers to common BookCycle questions right now. Try a topic below or send your question to support, and the team can help.", faq: null };
}
