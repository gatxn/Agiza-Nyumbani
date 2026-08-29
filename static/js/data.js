/**
 * Multi-Vendor Marketplace Platform
 * Initial Seed Data & Domain Models
 */

export const INITIAL_DATA = {
  categories: [
    { id: 'cat-1', name: 'All Categories', slug: 'all', icon: 'grid', count: 24 },
    { id: 'cat-2', name: 'Tech & Electronics', slug: 'electronics', icon: 'cpu', parent_id: null, count: 8 },
    { id: 'cat-3', name: 'Home Repairs & Craft', slug: 'home-repairs', icon: 'tool', parent_id: null, count: 6 },
    { id: 'cat-4', name: 'Health & Beauty', slug: 'health-beauty', icon: 'heart', parent_id: null, count: 5 },
    { id: 'cat-5', name: 'Fitness & Coaching', slug: 'fitness', icon: 'activity', parent_id: null, count: 5 },
    { id: 'cat-6', name: 'Fashion & Apparel', slug: 'fashion', icon: 'shopping-bag', parent_id: null, count: 4 },
  ],

  users: [
    {
      id: 'usr-1',
      username: 'elena_vance',
      email: 'elena@example.com',
      role: 'USER',
      current_mode: 'CUSTOMER',
      vendor_status: 'NOT_VENDOR',
      auth_provider: 'LOCAL',
      password_salt: '5e4b14f4db0fca2f89fbd488819ce346',
      password_hash: '3c1cdc6f1375be31e006fef81f98a10e1817412fcf0223aea64c7f1f92813827',
      first_name: 'Elena',
      last_name: 'Vance',
      phone: '+255 712 345 678',
      address: '742 Evergreen Terrace',
      city: 'Springfield',
      state: 'OR',
      country: 'USA',
      postal_code: '97477',
      is_verified: true,
      is_active: true,
      created_at: '2026-01-15T10:00:00Z'
    },
    {
      id: 'usr-2',
      username: 'apex_motors',
      email: 'contact@apextech.com',
      role: 'USER',
      current_mode: 'VENDOR',
      vendor_status: 'APPROVED',
      auth_provider: 'LOCAL',
      password_salt: '8b6037733d4b6bd316538c8485ced732',
      password_hash: '95fc9d5d8ad82d8d6f666bf5384ff57fc7ffb08468ce67dc8d555948d8d9e6d7',
      first_name: 'David',
      last_name: 'Miller',
      phone: '+255 713 456 789',
      address: '100 Industrial Parkway',
      city: 'Seattle',
      state: 'WA',
      country: 'USA',
      postal_code: '98101',
      is_verified: true,
      is_active: true,
      created_at: '2026-01-10T09:00:00Z',
      vendor_profile: {
        id: 'vp-1',
        business_name: 'Apex Tech & EV Solutions',
        business_description: 'Premier certified electric vehicle diagnostics, audio upgrades, and smart drone engineering equipment.',
        business_address: '100 Industrial Parkway, Seattle, WA 98101',
        business_category: 'Tech & Electronics',
        legal_permit: 'LIC-WA-2026-89412',
        legal_permit_status: 'Verified',
        is_approved: true,
        approval_status: 'approved',
        approval_date: '2026-01-12T14:30:00Z',
        rating: 4.9,
        reviews_count: 128,
        commission_rate: 0.10,
        bank_details: { bank: 'Chase Commercial', routing: '•••• 4412', account: '•••• 9821' },
        business_hours: { mon_fri: '08:00 AM - 06:00 PM', sat: '09:00 AM - 03:00 PM', sun: 'Closed' }
      }
    },
    {
      id: 'usr-3',
      username: 'zenith_spa',
      email: 'hello@zenithwellness.com',
      role: 'USER',
      current_mode: 'VENDOR',
      vendor_status: 'PENDING',
      auth_provider: 'LOCAL',
      password_salt: 'e563b0d22ab6b4d29152cd0f1e465801',
      password_hash: 'f4a59f98f00304cc8b3594738a477608259e89b451315bbf5bfabdfac69e8a35',
      first_name: 'Sophia',
      last_name: 'Laurent',
      phone: '+255 714 567 890',
      address: '220 Grand Avenue, Suite 4B',
      city: 'Portland',
      state: 'OR',
      country: 'USA',
      postal_code: '97201',
      is_verified: true,
      is_active: true,
      created_at: '2026-02-01T11:20:00Z',
      vendor_profile: {
        id: 'vp-2',
        business_name: 'Zenith Wellness & Holistic Spa',
        business_description: 'Certified aromatherapeutic restoration, acupuncture, and sports massage therapy.',
        business_address: '220 Grand Avenue, Suite 4B, Portland, OR',
        business_category: 'Health & Beauty',
        legal_permit: 'PERMIT-OR-90822-SPA.pdf',
        legal_permit_status: 'Pending Verification',
        is_approved: false,
        approval_status: 'pending',
        approval_date: null,
        rating: 4.8,
        reviews_count: 34,
        commission_rate: 0.10,
        bank_details: { bank: 'Wells Fargo', routing: '•••• 1290', account: '•••• 5543' },
        business_hours: { mon_fri: '09:00 AM - 07:00 PM', sat_sun: '10:00 AM - 06:00 PM' }
      }
    },
    {
      id: 'usr-4',
      username: 'Admin/Gatxn',
      email: 'admin@marketplace.com',
      role: 'ADMIN',
      current_mode: 'CUSTOMER',
      vendor_status: 'NOT_VENDOR',
      auth_provider: 'LOCAL',
      password_salt: 'fd9624b9421dc2ccd92525f1d87d9d1c',
      password_hash: '2f9b8f9c5395ca7810622628d951d8c18b0fa64244febe371cb20011b1e093ba',
      first_name: 'Gatxn',
      last_name: 'Sterling',
      phone: '+255 715 678 901',
      address: 'Marketplace HQ, 100 Innovation Way',
      city: 'San Francisco',
      state: 'CA',
      country: 'USA',
      postal_code: '94105',
      is_verified: true,
      is_active: true,
      created_at: '2025-12-01T00:00:00Z'
    }
  ],

  products: [
    {
      id: 'prod-1',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      vendor_rating: 4.9,
      category_id: 'cat-2',
      category_name: 'Tech & Electronics',
      type: 'product',
      name: 'UltraCore Pro ANC Wireless Headphones',
      description: 'Studio-grade active noise cancellation headphones featuring 40mm beryllium drivers, 50-hour battery life, and spatial audio precision.',
      price: 649974,
      pricing_type: 'fixed',
      stock_quantity: 42,
      unit: 'pieces',
      status: 'active',
      rating: 4.9,
      reviews_count: 48,
      is_featured: true,
      images: [
        'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1484704849700-f032a568e944?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1546435770-a3e426bf472b?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Battery Life': '50 Hours ANC ON',
        'Connectivity': 'Bluetooth 5.3 + 3.5mm Aux',
        'Noise Cancellation': 'Hybrid ANC (-42dB)',
        'Weight': '240g',
        'Warranty': '2 Years Replacement'
      }
    },
    {
      id: 'prod-2',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      vendor_rating: 4.9,
      category_id: 'cat-2',
      category_name: 'Tech & Electronics',
      type: 'service',
      name: 'EV Diagnostic & Smart Inverter Tuning',
      description: 'Comprehensive diagnostic scan of vehicle battery health, inverter thermal tuning, and smart dashboard telemetry calibration by master technicians.',
      price: 468000,
      pricing_type: 'hourly',
      duration_minutes: 90,
      availability_schedule: {
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
        slots: ['09:00 AM', '11:00 AM', '02:00 PM', '04:00 PM']
      },
      stock_quantity: 99,
      unit: 'sessions',
      status: 'active',
      rating: 5.0,
      reviews_count: 32,
      is_featured: true,
      images: [
        'https://images.unsplash.com/photo-1563720223185-11003d516935?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1517524008697-84bbe3c3fd98?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Duration': '90 Minutes',
        'Technician Certification': 'ASE Certified Master Tech',
        'Location': 'On-Site Garage or Workshop',
        'Includes': 'Full PDF Battery Health & Calibration Report'
      }
    },
    {
      id: 'prod-3',
      vendor_id: 'usr-3',
      vendor_name: 'Zenith Wellness & Holistic Spa',
      vendor_rating: 4.8,
      category_id: 'cat-4',
      category_name: 'Health & Beauty',
      type: 'service',
      name: 'Deep Tissue Botanical Aromatherapy Session',
      description: 'Restorative bodywork combining organic botanical essential oils, hot volcanic stones, and targeted muscle tension relief techniques.',
      price: 312000,
      pricing_type: 'fixed',
      duration_minutes: 60,
      availability_schedule: {
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        slots: ['10:00 AM', '11:30 AM', '01:30 PM', '03:30 PM', '05:00 PM']
      },
      stock_quantity: 99,
      unit: 'sessions',
      status: 'active',
      rating: 4.8,
      reviews_count: 24,
      is_featured: true,
      images: [
        'https://images.unsplash.com/photo-1540555700478-4be289fbecef?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1544161515-4ab6ce6db874?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Duration': '60 Minutes',
        'Includes': 'Custom Herb Blending + Scalp Massage',
        'Therapist': 'Licensed Massage Practitioner (LMT)'
      }
    },
    {
      id: 'prod-4',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      vendor_rating: 4.9,
      category_id: 'cat-2',
      category_name: 'Tech & Electronics',
      type: 'product',
      name: 'QuantumLens 4K HDR Gimbal Action Camera',
      description: 'Rugged waterproof 4K/120fps pocket action camera with 6-axis mechanical gimbal stabilization and AI horizon lock.',
      price: 907400,
      pricing_type: 'fixed',
      stock_quantity: 18,
      unit: 'pieces',
      status: 'active',
      rating: 4.7,
      reviews_count: 19,
      is_featured: false,
      images: [
        'https://images.unsplash.com/photo-1526170375885-4d8ecf77b99f?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Video Resolution': '4K @ 120fps / 1080p @ 240fps',
        'Waterproofing': '16m Submersible without housing',
        'Sensor': '1/1.3-inch CMOS Sensor',
        'Battery': '180 Minutes continuous recording'
      }
    },
    {
      id: 'prod-5',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      vendor_rating: 4.9,
      category_id: 'cat-3',
      category_name: 'Home Repairs & Craft',
      type: 'service',
      name: 'Smart Home Automation & Mesh Network Setup',
      description: 'Professional installation and secure configuration of IoT mesh nodes, smart lighting hubs, smart locks, and central home server integration.',
      price: 572000,
      pricing_type: 'fixed',
      duration_minutes: 120,
      availability_schedule: {
        days: ['Monday', 'Wednesday', 'Friday', 'Saturday'],
        slots: ['09:00 AM', '01:00 PM', '04:00 PM']
      },
      stock_quantity: 50,
      unit: 'appointments',
      status: 'active',
      rating: 4.9,
      reviews_count: 41,
      is_featured: true,
      images: [
        'https://images.unsplash.com/photo-1558002038-1055907df827?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1513694203232-719a280e022f?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Duration': '120 Minutes',
        'Scope': 'Up to 24 smart nodes configured',
        'Security': 'WPA3 Enterprise + VLAN segmentation'
      }
    },
    {
      id: 'prod-6',
      vendor_id: 'usr-3',
      vendor_name: 'Zenith Wellness & Holistic Spa',
      vendor_rating: 4.8,
      category_id: 'cat-5',
      category_name: 'Fitness & Coaching',
      type: 'service',
      name: 'Private Athletic Biomechanics & Conditioning',
      description: 'One-on-one kinematic movement assessment, injury prevention protocol, and customized functional power training session.',
      price: 247000,
      pricing_type: 'hourly',
      duration_minutes: 60,
      availability_schedule: {
        days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
        slots: ['07:00 AM', '08:30 AM', '12:00 PM', '05:30 PM']
      },
      stock_quantity: 99,
      unit: 'sessions',
      status: 'active',
      rating: 4.9,
      reviews_count: 15,
      is_featured: false,
      images: [
        'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Coach': 'CSCS Certified Strength Coach',
        'Duration': '60 Minutes',
        'Includes': 'Custom Periodization App Access'
      }
    },
    {
      id: 'prod-7',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      vendor_rating: 4.9,
      category_id: 'cat-6',
      category_name: 'Fashion & Apparel',
      type: 'product',
      name: 'AeroShield Graphene All-Weather Modular Jacket',
      description: 'Thermal-regulating waterproof jacket crafted with carbon graphene weave, magnetic quick-access pockets, and stowable hood.',
      price: 492700,
      pricing_type: 'fixed',
      stock_quantity: 8,
      unit: 'pieces',
      status: 'active',
      rating: 4.6,
      reviews_count: 27,
      is_featured: false,
      images: [
        'https://images.unsplash.com/photo-1551028719-00167b16eac5?w=800&auto=format&fit=crop&q=80',
        'https://images.unsplash.com/photo-1544441893-675973e31985?w=800&auto=format&fit=crop&q=80'
      ],
      specs: {
        'Material': 'Graphene-infused Recycled Ripstop Nylon',
        'Waterproof Rating': '20,000mm Hydrostatic Head',
        'Breathability': '25,000g/m²/24hr',
        'Fit': 'Athletic Modular'
      }
    }
  ],

  reviews: [
    {
      id: 'rev-1',
      product_id: 'prod-1',
      vendor_id: 'usr-2',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      rating: 5,
      comment: 'Exceptional noise cancellation and crystal clear audio fidelity. The build quality feels ultra premium!',
      created_at: '2026-02-10T14:20:00Z'
    },
    {
      id: 'rev-2',
      product_id: 'prod-2',
      vendor_id: 'usr-2',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      rating: 5,
      comment: 'David solved an intermittent battery calibration error in under an hour. Outstanding diagnostic telemetry report!',
      created_at: '2026-02-04T16:45:00Z'
    },
    {
      id: 'rev-3',
      product_id: 'prod-3',
      vendor_id: 'usr-3',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      rating: 5,
      comment: 'Pure bliss. The aromatherapy blend was tailored specifically for muscle tightness. Booking another session next week!',
      created_at: '2026-01-28T12:00:00Z'
    }
  ],

  orders: [
    {
      id: 'ord-101',
      order_number: 'ORD-77402',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      order_status: 'delivered',
      payment_status: 'paid',
      payment_method: 'card',
      created_at: '2026-02-08T15:30:00Z',
      subtotal: 649974,
      tax_amount: 32500,
      shipping_fee: 0,
      discount_amount: 65000,
      promo_code: 'SAVE10',
      total_amount: 617474,
      shipping_address: {
        recipient: 'Elena Vance',
        street: '742 Evergreen Terrace',
        city: 'Springfield',
        state: 'OR',
        postal: '97477',
        phone: '+255 712 345 678'
      },
      items: [
        {
          product_id: 'prod-1',
          name: 'UltraCore Pro ANC Wireless Headphones',
          price: 649974,
          quantity: 1,
          thumb: 'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?w=800&auto=format&fit=crop&q=80'
        }
      ]
    },
    {
      id: 'ord-102',
      order_number: 'ORD-89104',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      order_status: 'processing',
      payment_status: 'paid',
      payment_method: 'wallet',
      created_at: '2026-02-14T09:15:00Z',
      subtotal: 492700,
      tax_amount: 24648,
      shipping_fee: 26000,
      discount_amount: 0,
      promo_code: '',
      total_amount: 543348,
      shipping_address: {
        recipient: 'Elena Vance',
        street: '742 Evergreen Terrace',
        city: 'Springfield',
        state: 'OR',
        postal: '97477',
        phone: '+255 712 345 678'
      },
      items: [
        {
          product_id: 'prod-7',
          name: 'AeroShield Graphene All-Weather Modular Jacket',
          price: 492700,
          quantity: 1,
          thumb: 'https://images.unsplash.com/photo-1551028719-00167b16eac5?w=800&auto=format&fit=crop&q=80'
        }
      ]
    }
  ],

  bookings: [
    {
      id: 'bk-89421',
      booking_number: 'BK-89421',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      customer_phone: '+255 712 345 678',
      vendor_id: 'usr-2',
      vendor_name: 'Apex Tech & EV Solutions',
      product_id: 'prod-2',
      service_name: 'EV Diagnostic & Smart Inverter Tuning',
      booking_date: '2026-08-20',
      time_slot: '11:00 AM',
      duration_minutes: 90,
      amount: 468000,
      status: 'confirmed',
      special_requirements: 'Vehicle: 2025 Lucid Air Pure. Focus on regenerative braking inverter telemetry.',
      created_at: '2026-08-14T10:00:00Z'
    },
    {
      id: 'bk-89422',
      booking_number: 'BK-89422',
      customer_id: 'usr-1',
      customer_name: 'Elena Vance',
      customer_phone: '+255 712 345 678',
      vendor_id: 'usr-3',
      vendor_name: 'Zenith Wellness & Holistic Spa',
      product_id: 'prod-3',
      service_name: 'Deep Tissue Botanical Aromatherapy Session',
      booking_date: '2026-08-22',
      time_slot: '01:30 PM',
      duration_minutes: 60,
      amount: 312000,
      status: 'pending',
      special_requirements: 'Requesting eucalyptus & cedarwood organic oils.',
      created_at: '2026-08-15T16:30:00Z'
    }
  ],

  daily_payments: [
    { date: '2026-08-03', orders_count: 14, total_volume: 8893300, platform_commission: 889330, status: 'Settled' },
    { date: '2026-08-04', orders_count: 19, total_volume: 12714000, platform_commission: 1271400, status: 'Settled' },
    { date: '2026-08-05', orders_count: 12, total_volume: 7748650, platform_commission: 774878, status: 'Settled' },
    { date: '2026-08-06', orders_count: 22, total_volume: 14666080, platform_commission: 1466608, status: 'Settled' },
    { date: '2026-08-07', orders_count: 28, total_volume: 18746000, platform_commission: 1874600, status: 'Settled' },
    { date: '2026-08-08', orders_count: 31, total_volume: 21971040, platform_commission: 2197104, status: 'Settled' },
    { date: '2026-08-09', orders_count: 25, total_volume: 15912000, platform_commission: 1591200, status: 'Settled' },
    { date: '2026-08-10', orders_count: 18, total_volume: 11232260, platform_commission: 1123226, status: 'Settled' },
    { date: '2026-08-11', orders_count: 24, total_volume: 15548000, platform_commission: 1554800, status: 'Settled' },
    { date: '2026-08-12', orders_count: 29, total_volume: 19475300, platform_commission: 1947530, status: 'Settled' },
    { date: '2026-08-13', orders_count: 35, total_volume: 23764000, platform_commission: 2376400, status: 'Settled' },
    { date: '2026-08-14', orders_count: 38, total_volume: 25636520, platform_commission: 2563652, status: 'Settled' },
    { date: '2026-08-15', orders_count: 42, total_volume: 29224000, platform_commission: 2922400, status: 'Processing' },
    { date: '2026-08-16', orders_count: 16, total_volume: 10712000, platform_commission: 1071200, status: 'Active Today' }
  ],

  notifications: [
    { id: 'notif-1', user_id: 'usr-1', title: 'Order Dispatched', message: 'Your order ORD-89104 is now processing and will ship soon.', is_read: false, created_at: '10 mins ago' },
    { id: 'notif-2', user_id: 'usr-2', title: 'New Booking Request', message: 'Elena Vance requested EV Diagnostic on Aug 20 at 11:00 AM.', is_read: false, created_at: '1 hour ago' },
    { id: 'notif-3', user_id: 'usr-4', title: 'Pending Vendor Application', message: 'Zenith Wellness & Holistic Spa submitted legal permits for review.', is_read: false, created_at: '2 hours ago' }
  ]
};
