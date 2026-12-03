// Demo content from the original MAC template (MIT, Hummingbird UI). Each home section shows it
// only while the site has no content of its own for that section (see README "Content mapping").
const photo = (name: string) => `/mac/photos/${name}`;

export const demo = {
  hero: {
    title: 'Stay ahead of the curve with our forward-thinking',
    lead: 'An award-winning SEO agency with disciplines in digital marketing, design, and website development. Focused on understanding you.',
    stat: '230+',
    statLabel: 'some big companies that we work with, and trust us very much',
    card: 'Drive more traffic and product sales',
    cardKicker: 'Drive More Traffic and Sales',
  },
  brands: [
    { src: '/mac/images/brand-1.png', alt: 'Afterpay', width: 109, height: 34 },
    { src: '/mac/images/brand-2.png', alt: 'Basecamp', width: 115, height: 34 },
    { src: '/mac/images/brand-3.png', alt: 'Maze', width: 99, height: 34 },
  ],
  about: {
    title: 'Provide the best service with out of the box ideas',
    text: 'We are a passionate team of digital marketing enthusiasts dedicated to helping businesses succeed in the digital world. With years of experience and a deep understanding of the ever-evolving online landscape, we stay at the forefront of industry trends and technologies.',
    projects: '920',
    projectsLabel: 'Project finish with superbly',
  },
  team: [photo('avatar-1.webp'), photo('avatar-2.webp'), photo('avatar-3.webp'), photo('avatar-4.webp')],
  video: 'https://www.youtube.com/watch?v=zpOULjyy-n8',
  casesTitle: 'Real-world examples of how we have helped companies achieve their marketing objectives.',
  cases: [
    { title: 'Studio Flow – Creative Workspace', client: 'Flow Studio', year: '2023', category: 'UI/UX Design', image: 'case-1' },
    { title: 'Ai Wave – Ai Chatbot Mobile App', client: 'Ai Corporation', year: '2023', category: 'UI/UX Design', image: 'case-2' },
    { title: 'App Lancer – Freelance Marketplace', client: 'Lancer Corporation', year: '2023', category: 'UI/UX Design', image: 'case-3' },
    { title: 'Palette – Brand Identity System', client: 'Palette Co', year: '2022', category: 'Branding', image: 'case-4' },
    { title: 'Sketchbook – Product Discovery', client: 'Northwind', year: '2022', category: 'Branding', image: 'case-5' },
    { title: 'Metric – SEO Growth Campaign', client: 'Metric Labs', year: '2023', category: 'Digital Marketing', image: 'case-6' },
  ].map((c) => ({ ...c, image: { src: photo(`${c.image}-920.webp`), srcset: `${photo(`${c.image}-460.webp`)} 460w, ${photo(`${c.image}-920.webp`)} 920w`, alt: '' }, href: '' })),
  testimonials: [
    {
      quote: 'They thoroughly analyze our industry and target audience, allowing them to develop customized campaigns that effectively reach and engage our customers. Their creative ideas and cutting-edge techniques have helped us stay ahead of the competition.',
      name: 'Michael Kaizer',
      role: 'CEO of Basecamp Corp',
      avatar: photo('avatar-3.webp'),
    },
    {
      quote: 'Working with this agency has been a true partnership. They took the time to understand our goals, and within six months our organic traffic doubled while our cost per lead dropped by a third.',
      name: 'Sophia Martinez',
      role: 'Marketing Lead at Afterpay',
      avatar: photo('avatar-2.webp'),
    },
    {
      quote: 'What sets them apart is their commitment to transparency. Every report is clear, every decision is backed by data, and every campaign is tuned until it performs. We finally know where our budget goes.',
      name: 'Daniel Brooks',
      role: 'Founder of Maze Labs',
      avatar: photo('avatar-4.webp'),
    },
    {
      quote: 'From the first workshop to launch, the team was sharp, fast and genuinely invested in our success. Our new brand and website have changed how customers see us – and the numbers show it.',
      name: 'Amelia Chen',
      role: 'COO of Palette Co',
      avatar: photo('avatar-5.webp'),
    },
    {
      quote: 'They rebuilt our paid search strategy from the ground up. Return on ad spend is up 180%, and the weekly check-ins mean we are never left guessing about what comes next.',
      name: 'Robert Hale',
      role: 'Director at Northwind',
      avatar: photo('avatar-6.webp'),
    },
  ],
  faqTitle: 'Frequently asked questions',
  faqText: 'Answers to the questions we hear most. Still wondering about something? Get in touch.',
  faqs: [
    {
      q: 'Why is digital marketing important for my business?',
      a: 'Digital marketing allows businesses to reach and engage with a wider audience, generate leads, drive website traffic, and increase brand visibility. It provides measurable results, allows for targeted marketing efforts, and enables businesses to adapt and optimize their strategies based on data and insights.',
    },
    {
      q: "How can digital marketing help improve my website's visibility?",
      a: 'Through search engine optimization, quality content and smart link building, we make your site easier for search engines to understand and rank. Paid search and social campaigns put you in front of the right audience while organic rankings grow.',
    },
    {
      q: 'How long does it take to see results from digital marketing efforts?',
      a: 'Paid campaigns can deliver traffic within days. SEO and content usually show meaningful gains in three to six months, compounding over time. We share clear milestones up front so you always know what to expect.',
    },
    {
      q: 'How do you measure the success of digital marketing campaigns?',
      a: 'We agree on the metrics that matter to your business – traffic, leads, conversions, revenue and return on ad spend — and track them in a shared dashboard with monthly reports and recommendations.',
    },
  ],
  blogTitle: 'Latest insights, news and stories from our team',
  blogText: 'Ideas on SEO, content, paid media and growth, written by the people who do the work every day.',
  posts: [
    { title: 'How a Digital Marketing Agency Can Boost Your Business', excerpt: 'We are the top digital marketing agency for branding corp. We offer a full range of engine optimization, content and paid media services.', minutes: 5, href: '' },
    { title: 'The Latest Trends and Strategies with a Digital Marketing Agency', excerpt: 'Working with this digital marketing agency has been a true partnership. They have taken the time to understand our goals.', minutes: 5, href: '' },
    { title: 'Maximizing ROI with the Expertise of a Digital Marketing Agency', excerpt: 'What sets this digital marketing agency apart is their commitment to transparency and measurable, data-driven results.', minutes: 5, href: '' },
  ],
  cta: 'Ready to work with us?',
  footerAbout: 'We help ambitious brands grow with SEO, social media, paid ads and content that converts — measurable, transparent and built around you.',
};

export type CaseItem = {
  title: string;
  client: string;
  year: string;
  category: string;
  href: string;
  image: { src: string; srcset?: string; alt: string } | null;
};
