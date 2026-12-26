import type { SessionRole } from '../services/dashboardAuth.js';

export type ApiAccessLevel = 'all' | 'write' | 'admin' | 'super_admin';

export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'TSI WhatsApp Gateway Service API',
    version: '1.0.0',
    description:
      'REST API documentation untuk TSI WhatsApp Gateway Service (Baileys + BullMQ + Firebase Realtime Database).\n\n' +
      '**Autentikasi & Isolasi Multi-User:**\n' +
      '- Semua endpoint `/api/*` (kecuali `/api/health`, `/api/auth/login`, `/api/auth/google`) memerlukan **API Key** (`x-api-key` header, `Authorization: Bearer <API_KEY>`, atau query `?apiKey=<API_KEY>`) **atau** sesi login dashboard yang aktif.\n' +
      '- Setiap user memiliki sesi pairing WhatsApp sendiri. Pengiriman pesan via API Key **hanya** menggunakan nomor WhatsApp yang dipairing oleh pemilik API Key tersebut.\n' +
      '- Jika Anda mengakses halaman ini setelah login di dashboard, cookie sesi Anda otomatis berlaku untuk tombol **Try it out**.',
  },
  servers: [
    {
      url: '/',
      description: 'Current Server',
    },
  ],
  tags: [
    { name: 'Health', description: 'Status kesehatan server dan koneksi WhatsApp' },
    { name: 'Session', description: 'Manajemen sesi WhatsApp (QR, Pairing Code, Restart, Logout)' },
    { name: 'Messages', description: 'Pengiriman pesan teks, media, lokasi, status antrean, dan riwayat chat' },
    { name: 'Contacts', description: 'Manajemen daftar contact per-user (CRUD & import CSV)' },
    { name: 'Contact Groups', description: 'Manajemen grup contact per-user dan pengelolaan member grup (many-to-many)' },
    { name: 'API Keys', description: 'Manajemen API Key dinamis (buat, edit, rotasi, status, masa berlaku, callback webhook)' },
    { name: 'Users', description: 'Manajemen user dinamis di database — role, status, dan login Google OAuth (khusus Super Admin & Admin)' },
    { name: 'Monitoring', description: 'Monitoring terpusat seluruh sesi WhatsApp user, antrean BullMQ, dan aktivitas API Key (khusus Super Admin & Admin)' },
    { name: 'Tarif Langganan', description: 'Manajemen tarif langganan WhatsApp Service (CRUD khusus Super Admin; lihat tarif untuk role lain dan publik)' },
    { name: 'Langganan', description: 'Manajemen langganan, kuota pengiriman, dan tagihan/invoice' },
    { name: 'Voucher', description: 'Manajemen voucher diskon nominal & persentase (CRUD khusus Super Admin; validasi & promo tersedia untuk user)' },
    { name: 'Dashboard Auth', description: 'Autentikasi (lokal & Google OAuth) dan manajemen akun dashboard' },
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
        description: 'API Key dinamis dari database (atau fallback `API_KEY` env jika Firebase tidak aktif)',
      },
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'API Key dikirim sebagai `Authorization: Bearer <API_KEY>`',
      },
      ApiKeyQuery: {
        type: 'apiKey',
        in: 'query',
        name: 'apiKey',
        description: 'API Key dikirim melalui query parameter `?apiKey=<API_KEY>`',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          message: { type: 'string', example: 'Unauthorized: Dashboard login or a valid API Key is required.' },
        },
      },
      TarifLimits: {
        type: 'object',
        properties: {
          max_sessions: { type: 'integer', nullable: true, example: 5 },
          max_messages_per_month: { type: 'integer', nullable: true, example: 50000 },
          max_api_keys: { type: 'integer', nullable: true, example: 10 },
          max_contacts: { type: 'integer', nullable: true, example: 1000 },
          max_contact_groups: { type: 'integer', nullable: true, example: 20 },
          allow_broadcast: { type: 'boolean', example: true },
        },
      },
      TarifApp: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'trf_a1b2c3d4e5f67890' },
          name: { type: 'string', example: 'Paket Pro' },
          description: { type: 'string', nullable: true, example: 'Multi-operator, broadcast terjadwal, dan prioritas antrean.' },
          price: { type: 'number', example: 249000 },
          original_price: { type: 'number', nullable: true, example: 299000 },
          unit: { type: 'string', example: 'IDR', description: 'Kode mata uang ISO 4217 (IDR, USD, EUR, dll.)' },
          billed: { type: 'string', enum: ['monthly', 'yearly'], example: 'monthly' },
          badge: { type: 'string', nullable: true, example: 'Populer' },
          features: {
            type: 'array',
            items: { type: 'string' },
            example: ['Hingga 5 Nomor WhatsApp Aktif', 'Kuota 50.000 Pesan / Bulan'],
          },
          limits: { $ref: '#/components/schemas/TarifLimits' },
          trial_days: { type: 'integer', example: 14 },
          sort_order: { type: 'integer', example: 1 },
          is_active: { type: 'boolean', example: true },
          created_at: { type: 'string', format: 'date-time' },
          update_at: { type: 'string', format: 'date-time' },
        },
      },
      QueuedMessageResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: true },
          message: { type: 'string', example: 'Message queued successfully' },
          data: {
            type: 'object',
            properties: {
              jobId: { type: 'string', example: '123' },
              dbMessageId: { type: 'string', nullable: true, example: '-OKa1b2c3d4e5f6' },
              to: { type: 'string', example: '6281234567890@s.whatsapp.net' },
            },
          },
        },
      },
      ChatHistoryItem: {
        type: 'object',
        properties: {
          id: { type: 'string', example: '-OKa1b2c3d4e5f6' },
          direction: { type: 'string', enum: ['inbound', 'outbound'], example: 'outbound' },
          remoteJid: { type: 'string', example: '6281234567890@s.whatsapp.net' },
          phone: { type: 'string', example: '6281234567890' },
          pushName: { type: 'string', nullable: true, example: 'Budi' },
          waMessageId: { type: 'string', nullable: true, example: '3EB0A1B2C3D4E5' },
          jobId: { type: 'string', nullable: true, example: '123' },
          type: { type: 'string', example: 'text' },
          content: { type: 'string', nullable: true, example: 'Halo dari TSI WhatsApp Service' },
          mediaUrl: { type: 'string', nullable: true },
          filename: { type: 'string', nullable: true },
          status: {
            type: 'string',
            enum: ['queued', 'processing', 'sent', 'failed', 'received'],
            example: 'sent',
          },
          error: { type: 'string', nullable: true },
          createdAt: { type: 'integer', example: 1735100000000 },
          updatedAt: { type: 'integer', example: 1735100002500 },
        },
      },
      ApiKeyRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'ak_9f2a4c8e1b3d5f70' },
          user_id: { type: 'string', example: 'usr_a1b2c3d4e5f60708' },
          user_name: { type: 'string', nullable: true, example: 'Budi Santoso' },
          user_email: { type: 'string', nullable: true, example: 'budi@company.com' },
          name: { type: 'string', example: 'Backend ERP' },
          callback_url: { type: 'string', nullable: true, example: 'https://erp.example.com/webhook/whatsapp' },
          webhook_secret: { type: 'string', nullable: true, example: 'whsec_a1b2c3d4e5f6...' },
          valid_to: { type: 'string', format: 'date-time', example: '2027-12-31T23:59:59.000Z' },
          status: {
            type: 'string',
            enum: ['active', 'suspend', 'revoke', 'pending'],
            example: 'active',
          },
          masked_key: { type: 'string', example: 'tsi_8f1a2b...9e4c' },
          is_expired: { type: 'boolean', example: false },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          rotated_at: { type: 'string', format: 'date-time', nullable: true },
          last_used_at: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      UserRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'usr_a1b2c3d4e5f60708' },
          name: { type: 'string', example: 'Budi Santoso' },
          email: { type: 'string', format: 'email', example: 'budi@company.com' },
          username: { type: 'string', nullable: true, example: 'budi' },
          has_password: { type: 'boolean', example: false },
          google_linked: { type: 'boolean', example: true },
          avatar_url: { type: 'string', nullable: true },
          role: { type: 'string', enum: ['admin', 'operator', 'viewer'], example: 'operator' },
          status: { type: 'string', enum: ['active', 'pending', 'suspend'], example: 'active' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          last_login_at: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      ContactRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'cnt_a1b2c3d4e5f60708' },
          user_id: { type: 'string', example: 'usr_a1b2c3d4e5f60708' },
          name: { type: 'string', example: 'Budi Santoso' },
          phone: { type: 'string', example: '6281234567890' },
          email: { type: 'string', format: 'email', nullable: true, example: 'budi@example.com' },
          company: { type: 'string', nullable: true, example: 'PT Maju Jaya' },
          city: { type: 'string', nullable: true, example: 'Jakarta' },
          notes: { type: 'string', nullable: true, example: 'Pelanggan prioritas' },
          tags: { type: 'array', items: { type: 'string' }, example: ['vip', 'customer'] },
          group_ids: {
            type: 'array',
            items: { type: 'string' },
            example: ['cgrp_a1b2c3d4e5f60708'],
          },
          is_unsubscribed: { type: 'boolean', example: false },
          wa_verified: { type: 'boolean', nullable: true, example: true },
          wa_checked_at: { type: 'string', format: 'date-time', nullable: true },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
      ContactGroupRecord: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'cgrp_a1b2c3d4e5f60708' },
          user_id: { type: 'string', example: 'usr_a1b2c3d4e5f60708' },
          name: { type: 'string', example: 'Pelanggan VIP' },
          description: { type: 'string', nullable: true, example: 'Daftar pelanggan prioritas' },
          color: { type: 'string', example: '#25d366' },
          member_count: { type: 'integer', example: 12 },
          member_ids: { type: 'array', items: { type: 'string' } },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }, { ApiKeyQuery: [] }],
  paths: {
    '/api/health': {
      get: {
        tags: ['Health'],
        summary: 'Cek kesehatan service',
        description: 'Endpoint publik (tanpa API Key) untuk memeriksa status server dan koneksi WhatsApp.',
        security: [],
        responses: {
          '200': {
            description: 'Service berjalan normal',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'healthy' },
                    timestamp: { type: 'string', format: 'date-time' },
                    whatsapp: {
                      type: 'object',
                      properties: {
                        connected: { type: 'boolean', example: true },
                        status: { type: 'string', example: 'connected' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },

    '/api/session/list': {
      get: {
        tags: ['Session'],
        summary: 'Daftar seluruh slot sesi WhatsApp milik akun beserta kuota paket',
        responses: {
          '200': { description: 'Daftar sesi WhatsApp dan ringkasan kuota slot sesi' },
          '401': { description: 'Unauthorized' },
        },
      },
      post: {
        tags: ['Session'],
        summary: 'Tambah slot sesi WhatsApp baru (dibatasi kuota max_sessions paket aktif)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', minLength: 2, maxLength: 60, example: 'CS Jakarta' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Slot sesi baru berhasil dibuat' },
          '403': { description: 'Kuota slot sesi penuh atau belum memiliki langganan aktif' },
        },
      },
    },

    '/api/session/list/{sessionId}': {
      patch: {
        tags: ['Session'],
        summary: 'Ubah nama sesi atau jadikan sebagai sesi default',
        parameters: [
          { name: 'sessionId', in: 'path', required: true, schema: { type: 'string', example: 'ses_a1b2c3d4e5f67890' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', example: 'Sales Utama' },
                  is_default: { type: 'boolean', example: true },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Sesi berhasil diperbarui' },
          '404': { description: 'Sesi tidak ditemukan' },
        },
      },
      delete: {
        tags: ['Session'],
        summary: 'Hapus slot sesi WhatsApp (logout + hapus kredensial)',
        parameters: [
          { name: 'sessionId', in: 'path', required: true, schema: { type: 'string', example: 'ses_a1b2c3d4e5f67890' } },
        ],
        responses: {
          '200': { description: 'Sesi berhasil dihapus' },
          '400': { description: 'Minimal harus tersisa 1 sesi' },
        },
      },
    },

    '/api/session/status': {
      get: {
        tags: ['Session'],
        summary: 'Cek status koneksi WhatsApp',
        parameters: [
          {
            name: 'sessionId',
            in: 'query',
            required: false,
            schema: { type: 'string', example: 'ses_a1b2c3d4e5f67890' },
            description: 'Opsional: ID sesi tertentu dari GET /api/session/list (kosong = sesi default).',
          },
        ],
        responses: {
          '200': {
            description: 'Informasi status sesi saat ini',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        status: {
                          type: 'string',
                          enum: ['disconnected', 'connecting', 'qr_ready', 'connected'],
                          example: 'connected',
                        },
                        isReady: { type: 'boolean', example: true },
                        user: {
                          type: 'object',
                          nullable: true,
                          properties: {
                            id: { type: 'string', example: '6281234567890:1@s.whatsapp.net' },
                            name: { type: 'string', example: 'TSI Gateway' },
                          },
                        },
                        lastConnectedAt: { type: 'string', format: 'date-time', nullable: true },
                        hasQrCode: { type: 'boolean', example: false },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': {
            description: 'Unauthorized',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },

    '/api/session/qr': {
      get: {
        tags: ['Session'],
        summary: 'Ambil QR Code untuk login WhatsApp',
        parameters: [
          {
            name: 'sessionId',
            in: 'query',
            required: false,
            schema: { type: 'string', example: 'ses_a1b2c3d4e5f67890' },
            description: 'Opsional: ID sesi tertentu (kosong = sesi default).',
          },
          {
            name: 'format',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['json', 'image'] },
            description: 'Isi `image` untuk mengembalikan langsung file `image/png`.',
          },
        ],
        responses: {
          '200': {
            description: 'Data QR Code (JSON atau PNG)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        qrCode: { type: 'string' },
                        qrCodeDataUrl: { type: 'string', example: 'data:image/png;base64,...' },
                      },
                    },
                  },
                },
              },
              'image/png': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          '401': {
            description: 'Unauthorized',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
          '409': {
            description: 'Nomor WhatsApp yang baru di-scan sudah terdaftar/dipairing pada sesi lain (code: PHONE_ALREADY_PAIRED)',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },

    '/api/session/pairing-code': {
      post: {
        tags: ['Session'],
        summary: 'Minta 8-digit Pairing Code (tanpa scan QR)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['phoneNumber'],
                properties: {
                  phoneNumber: {
                    type: 'string',
                    minLength: 8,
                    example: '6281234567890',
                    description: 'Nomor WhatsApp format internasional (tanpa +)',
                  },
                  sessionId: {
                    type: 'string',
                    example: 'ses_a1b2c3d4e5f67890',
                    description: 'Opsional: ID sesi tertentu dari GET /api/session/list (kosong = sesi default).',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Pairing code berhasil dibuat',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: { type: 'string', example: 'Pairing code generated successfully' },
                    data: {
                      type: 'object',
                      properties: {
                        phoneNumber: { type: 'string', example: '6281234567890' },
                        pairingCode: { type: 'string', example: 'ABCD-1234' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': { description: 'Validation error' },
          '401': { description: 'Unauthorized' },
          '409': {
            description: 'Nomor WhatsApp sudah terhubung/dipairing atau sedang dalam proses pairing pada sesi lain (code: PHONE_ALREADY_PAIRED)',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          },
        },
      },
    },

    '/api/session/restart': {
      post: {
        tags: ['Session'],
        summary: 'Restart socket koneksi WhatsApp',
        responses: {
          '200': {
            description: 'Socket sedang direstart',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: {
                      type: 'string',
                      example: 'WhatsApp service is restarting. Please check QR code or status shortly.',
                    },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/session/logout': {
      delete: {
        tags: ['Session'],
        summary: 'Logout WhatsApp dan hapus kredensial sesi',
        responses: {
          '200': {
            description: 'Berhasil logout dan membersihkan sesi',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: { type: 'string', example: 'WhatsApp logged out and session cleared successfully.' },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/messages/send-text': {
      post: {
        tags: ['Messages'],
        summary: 'Kirim pesan teks',
        description:
          'Secara default pesan masuk ke antrean BullMQ (anti-ban delay). Set `immediate: true` untuk mengirim langsung tanpa antrean.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['to', 'message'],
                properties: {
                  to: {
                    type: 'string',
                    example: '6281234567890',
                    description: 'Nomor HP tujuan (08.../628...) atau WhatsApp JID',
                  },
                  message: {
                    type: 'string',
                    example: 'Halo, ini pesan uji coba dari TSI WhatsApp Service.',
                  },
                  sessionId: {
                    type: 'string',
                    example: 'ses_a1b2c3d4e5f67890',
                    description: 'Opsional (alias: session_id): ID sesi pengirim dari GET /api/session/list. Jika kosong, menggunakan sesi default.',
                  },
                  delayMs: {
                    type: 'number',
                    example: 2000,
                    description: 'Opsional: durasi simulasi mengetik (ms)',
                  },
                  immediate: {
                    type: 'boolean',
                    default: false,
                    description: 'Jika true, kirim langsung tanpa melalui antrean Redis/BullMQ',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Pesan berhasil dimasukkan ke antrean atau terkirim langsung',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QueuedMessageResponse' },
              },
            },
          },
          '400': { description: 'Validation error' },
          '401': { description: 'Unauthorized' },
          '503': { description: 'WhatsApp client is not ready (ketika immediate: true)' },
        },
      },
    },

    '/api/messages/send-media': {
      post: {
        tags: ['Messages'],
        summary: 'Kirim pesan media (gambar, dokumen, video, audio)',
        description:
          'Bisa mengirim menggunakan `mediaUrl` (JSON) atau upload file langsung melalui `multipart/form-data` (maks. 30 MB).',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['to', 'mediaUrl'],
                properties: {
                  to: { type: 'string', example: '6281234567890' },
                  sessionId: {
                    type: 'string',
                    example: 'ses_a1b2c3d4e5f67890',
                    description: 'Opsional (alias: session_id): ID sesi pengirim (kosong = sesi default).',
                  },
                  type: {
                    type: 'string',
                    enum: ['image', 'document', 'video', 'audio'],
                    default: 'image',
                  },
                  mediaUrl: {
                    type: 'string',
                    format: 'uri',
                    example: 'https://example.com/sample.jpg',
                  },
                  caption: { type: 'string', example: 'Terlampir dokumen Anda' },
                  filename: { type: 'string', example: 'dokumen.pdf' },
                  mimetype: { type: 'string', example: 'application/pdf' },
                  delayMs: { type: 'number', example: 2000 },
                },
              },
            },
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['to', 'file'],
                properties: {
                  to: { type: 'string', example: '6281234567890' },
                  type: {
                    type: 'string',
                    enum: ['image', 'document', 'video', 'audio'],
                    default: 'image',
                  },
                  file: { type: 'string', format: 'binary' },
                  caption: { type: 'string', example: 'Lampiran file' },
                  filename: { type: 'string', example: 'laporan.pdf' },
                  mimetype: { type: 'string', example: 'application/pdf' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Pesan media berhasil dimasukkan ke antrean',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QueuedMessageResponse' },
              },
            },
          },
          '400': { description: 'Either mediaUrl or an uploaded file is required' },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/messages/send-location': {
      post: {
        tags: ['Messages'],
        summary: 'Kirim pesan lokasi (koordinat GPS)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['to', 'latitude', 'longitude'],
                properties: {
                  to: { type: 'string', example: '6281234567890' },
                  latitude: { type: 'number', example: -6.200000 },
                  longitude: { type: 'number', example: 106.816666 },
                  name: { type: 'string', example: 'Klinik ATM Sehat' },
                  address: { type: 'string', example: 'Jakarta, Indonesia' },
                  delayMs: { type: 'number', example: 2000 },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Pesan lokasi berhasil dimasukkan ke antrean',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/QueuedMessageResponse' },
              },
            },
          },
          '400': { description: 'Validation error' },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/messages/queue-status': {
      get: {
        tags: ['Messages'],
        summary: 'Cek statistik antrean BullMQ',
        responses: {
          '200': {
            description: 'Jumlah job di masing-masing status antrean',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: {
                      type: 'object',
                      properties: {
                        waiting: { type: 'integer', example: 0 },
                        active: { type: 'integer', example: 0 },
                        completed: { type: 'integer', example: 42 },
                        failed: { type: 'integer', example: 1 },
                        delayed: { type: 'integer', example: 0 },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/messages/history': {
      get: {
        tags: ['Messages'],
        summary: 'Ambil riwayat chat dari Firebase Realtime Database',
        parameters: [
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', default: 50, minimum: 1, maximum: 500 },
            description: 'Jumlah maksimal pesan yang ditampilkan',
          },
          {
            name: 'phone',
            in: 'query',
            required: false,
            schema: { type: 'string', example: '6281234567890' },
            description: 'Filter riwayat chat berdasarkan nomor HP tertentu',
          },
        ],
        responses: {
          '200': {
            description: 'Daftar riwayat pesan terbaru',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    firebaseEnabled: { type: 'boolean', example: true },
                    data: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/ChatHistoryItem' },
                    },
                  },
                },
              },
            },
          },
          '401': { description: 'Unauthorized' },
        },
      },
    },

    '/api/auth/session': {
      get: {
        tags: ['Dashboard Auth'],
        summary: 'Cek status sesi login dashboard',
        security: [],
        responses: {
          '200': {
            description: 'Status autentikasi dashboard',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    authenticated: { type: 'boolean', example: true },
                    username: { type: 'string', example: 'admin' },
                  },
                },
              },
            },
          },
        },
      },
    },

    '/api/auth/login': {
      post: {
        tags: ['Dashboard Auth'],
        summary: 'Login ke dashboard (set session cookie)',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['username', 'password'],
                properties: {
                  username: { type: 'string', example: 'admin' },
                  password: { type: 'string', format: 'password', example: 'admin123' },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Login berhasil',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: { type: 'string', example: 'Login berhasil.' },
                  },
                },
              },
            },
          },
          '401': { description: 'Username atau password salah' },
        },
      },
    },

    '/api/auth/logout': {
      post: {
        tags: ['Dashboard Auth'],
        summary: 'Logout dari dashboard',
        security: [],
        responses: {
          '200': {
            description: 'Berhasil logout',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    message: { type: 'string', example: 'Dashboard logged out.' },
                  },
                },
              },
            },
          },
        },
      },
    },

    '/api/auth/config': {
      get: {
        tags: ['Dashboard Auth'],
        summary: 'Ambil informasi akun dashboard (memerlukan sesi login dashboard)',
        responses: {
          '200': { description: 'Informasi akun dashboard' },
          '401': { description: 'Unauthorized' },
        },
      },
      put: {
        tags: ['Dashboard Auth'],
        summary: 'Ubah username atau password akun dashboard',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['currentPassword', 'username'],
                properties: {
                  currentPassword: { type: 'string', format: 'password' },
                  username: { type: 'string', minLength: 3, maxLength: 64, example: 'admin' },
                  newPassword: { type: 'string', format: 'password', minLength: 6 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Akun dashboard berhasil diperbarui' },
          '400': { description: 'Validation error' },
          '401': { description: 'Unauthorized atau password saat ini salah' },
        },
      },
    },

    '/api/api-keys': {
      get: {
        tags: ['API Keys'],
        summary: 'Daftar API Key (user melihat miliknya sendiri; admin melihat semua)',
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['active', 'suspend', 'revoke', 'pending'] },
            description: 'Filter berdasarkan status API Key',
          },
          {
            name: 'scope',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['all', 'mine'] },
            description: 'Khusus admin: `mine` untuk melihat hanya API Key milik sendiri',
          },
        ],
        responses: {
          '200': {
            description: 'Daftar API Key',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: { type: 'array', items: { $ref: '#/components/schemas/ApiKeyRecord' } },
                  },
                },
              },
            },
          },
          '401': { description: 'Dashboard login required' },
        },
      },
      post: {
        tags: ['API Keys'],
        summary: 'Buat API Key baru (memerlukan sesi login dashboard)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'valid_to'],
                properties: {
                  name: { type: 'string', example: 'Backend ERP' },
                  callback_url: { type: 'string', nullable: true, example: 'https://erp.example.com/webhook/whatsapp' },
                  webhook_secret: { type: 'string', nullable: true, description: 'Opsional (auto-generate jika kosong)' },
                  valid_to: { type: 'string', format: 'date-time', example: '2027-12-31T23:59:59.000Z' },
                  status: { type: 'string', enum: ['active', 'suspend', 'revoke', 'pending'], default: 'active' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'API Key berhasil dibuat (nilai `api_key` hanya ditampilkan sekali)' },
          '400': { description: 'Validation error' },
          '401': { description: 'Dashboard login required' },
        },
      },
    },

    '/api/api-keys/{id}': {
      get: {
        tags: ['API Keys'],
        summary: 'Detail API Key berdasarkan ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Detail API Key' },
          '404': { description: 'API Key tidak ditemukan' },
        },
      },
      patch: {
        tags: ['API Keys'],
        summary: 'Perbarui nama, callback_url, valid_to, atau status API Key',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', example: 'Backend ERP Production' },
                  callback_url: { type: 'string', nullable: true, example: 'https://erp.example.com/webhook/whatsapp' },
                  valid_to: { type: 'string', format: 'date-time', example: '2028-06-30T23:59:59.000Z' },
                  status: { type: 'string', enum: ['active', 'suspend', 'revoke', 'pending'] },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'API Key berhasil diperbarui' },
          '400': { description: 'Validation error' },
          '404': { description: 'API Key tidak ditemukan' },
        },
      },
      delete: {
        tags: ['API Keys'],
        summary: 'Hapus API Key secara permanen',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'API Key berhasil dihapus' },
          '404': { description: 'API Key tidak ditemukan' },
        },
      },
    },

    '/api/api-keys/{id}/rotate': {
      post: {
        tags: ['API Keys'],
        summary: 'Rotasi secret API Key (key lama langsung invalid)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  valid_to: { type: 'string', format: 'date-time', description: 'Opsional: perpanjang masa berlaku saat rotasi' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'API Key berhasil dirotasi (nilai `api_key` baru hanya ditampilkan sekali)' },
          '400': { description: 'API Key berstatus revoke tidak dapat dirotasi' },
          '404': { description: 'API Key tidak ditemukan' },
        },
      },
    },

    '/api/auth/google': {
      post: {
        tags: ['Dashboard Auth'],
        summary: 'Login dashboard menggunakan Google ID Token (Google Identity Services)',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['credential'],
                properties: {
                  credential: { type: 'string', description: 'JWT ID Token dari Google Sign-In' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Login Google berhasil dan cookie sesi diset' },
          '401': { description: 'Token Google tidak valid atau kedaluwarsa' },
          '403': { description: 'Email belum terdaftar atau status akun pending/suspend' },
        },
      },
    },

    '/api/users': {
      get: {
        tags: ['Users'],
        summary: 'Daftar semua user (khusus admin)',
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['active', 'pending', 'suspend'] },
          },
          {
            name: 'role',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['admin', 'operator', 'viewer'] },
          },
        ],
        responses: {
          '200': {
            description: 'Daftar user',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: { type: 'array', items: { $ref: '#/components/schemas/UserRecord' } },
                  },
                },
              },
            },
          },
          '401': { description: 'Dashboard login required' },
          '403': { description: 'Admin role required' },
        },
      },
      post: {
        tags: ['Users'],
        summary: 'Tambah user baru ke database (khusus admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email'],
                properties: {
                  name: { type: 'string', example: 'Budi Santoso' },
                  email: { type: 'string', format: 'email', example: 'budi@company.com' },
                  username: { type: 'string', nullable: true, example: 'budi' },
                  password: { type: 'string', format: 'password', nullable: true, minLength: 6 },
                  role: { type: 'string', enum: ['admin', 'operator', 'viewer'], default: 'operator' },
                  status: { type: 'string', enum: ['active', 'pending', 'suspend'], default: 'active' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'User berhasil ditambahkan' },
          '400': { description: 'Validation error' },
          '409': { description: 'Email atau username sudah terdaftar' },
        },
      },
    },

    '/api/users/{id}': {
      get: {
        tags: ['Users'],
        summary: 'Detail user berdasarkan ID (khusus admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Detail user' },
          '404': { description: 'User tidak ditemukan' },
        },
      },
      patch: {
        tags: ['Users'],
        summary: 'Perbarui data, role, status, atau password user (khusus admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  username: { type: 'string', nullable: true },
                  password: { type: 'string', format: 'password', nullable: true, minLength: 6 },
                  role: { type: 'string', enum: ['admin', 'operator', 'viewer'] },
                  status: { type: 'string', enum: ['active', 'pending', 'suspend'] },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'User berhasil diperbarui' },
          '404': { description: 'User tidak ditemukan' },
          '409': { description: 'Email atau username sudah digunakan' },
        },
      },
      delete: {
        tags: ['Users'],
        summary: 'Hapus user dari database (khusus admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'User berhasil dihapus' },
          '404': { description: 'User tidak ditemukan' },
        },
      },
    },

    '/api/contacts': {
      get: {
        tags: ['Contacts'],
        summary: 'Daftar contact milik user yang sedang login / pemilik API Key',
        parameters: [
          {
            name: 'search',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Cari berdasarkan nama, nomor WhatsApp, email, atau tag',
          },
          {
            name: 'tag',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Filter berdasarkan tag contact',
          },
          {
            name: 'groupId',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Filter berdasarkan ID grup contact (cgrp_...)',
          },
        ],
        responses: {
          '200': {
            description: 'Daftar contact',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', example: true },
                    data: { type: 'array', items: { $ref: '#/components/schemas/ContactRecord' } },
                  },
                },
              },
            },
          },
        },
      },
      post: {
        tags: ['Contacts'],
        summary: 'Tambah contact baru',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'phone'],
                properties: {
                  name: { type: 'string', example: 'Budi Santoso' },
                  phone: { type: 'string', example: '081234567890' },
                  email: { type: 'string', format: 'email', nullable: true, example: 'budi@example.com' },
                  tags: { type: 'array', items: { type: 'string' } },
                  groupIds: { type: 'array', items: { type: 'string' }, example: ['cgrp_a1b2c3d4e5f60708'] },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Contact berhasil ditambahkan' },
          '400': { description: 'Validation error' },
          '409': { description: 'Nomor WhatsApp sudah terdaftar' },
        },
      },
    },

    '/api/contacts/template': {
      get: {
        tags: ['Contacts'],
        summary: 'Download template file CSV untuk import contact',
        responses: {
          '200': { description: 'File CSV template (`name,phone,email,tags`)' },
        },
      },
    },

    '/api/contacts/tags': {
      get: {
        tags: ['Contacts'],
        summary: 'Daftar semua tag/grup contact beserta jumlah contact-nya',
        responses: {
          '200': { description: 'Daftar tag contact' },
        },
      },
    },

    '/api/messages/broadcast': {
      post: {
        tags: ['Messages'],
        summary: 'Kirim broadcast pesan template ({{name}}, {{phone}}, {{email}}) ke contact berdasarkan tag atau semua contact (mendukung jadwal kirim)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['template'],
                properties: {
                  template: { type: 'string', example: 'Halo {{name}} dari {{company}} ({{city}}), ada info terbaru.' },
                  sessionId: {
                    type: 'string',
                    example: 'ses_a1b2c3d4e5f67890',
                    description: 'Opsional (alias: session_id): ID sesi pengirim (kosong = sesi default).',
                  },
                  groupId: { type: 'string', example: 'cgrp_a1b2c3d4e5f60708' },
                  groupIds: { type: 'array', items: { type: 'string' } },
                  tag: { type: 'string', example: 'vip' },
                  contactIds: { type: 'array', items: { type: 'string' } },
                  allContacts: { type: 'boolean', example: false },
                  scheduledAt: { type: 'string', format: 'date-time', description: 'Opsional: waktu jadwal kirim (ISO-8601)' },
                  delayMs: { type: 'integer', example: 3000 },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Broadcast berhasil dimasukkan ke antrean / dijadwalkan' },
          '400': { description: 'Target contact kosong atau validasi gagal' },
          '403': { description: 'Nomor WhatsApp milik akun Anda belum dipairing/terhubung' },
        },
      },
    },

    '/api/contacts/import': {
      post: {
        tags: ['Contacts'],
        summary: 'Import banyak contact sekaligus menggunakan file CSV',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: { type: 'string', format: 'binary', description: 'File .csv dengan kolom name, phone, email' },
                  mode: { type: 'string', enum: ['update', 'skip'], default: 'update' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Ringkasan hasil import CSV (created, updated, skipped, errors)' },
          '400': { description: 'Format CSV tidak valid' },
        },
      },
    },

    '/api/contacts/{id}': {
      get: {
        tags: ['Contacts'],
        summary: 'Detail contact berdasarkan ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Detail contact' },
          '404': { description: 'Contact tidak ditemukan' },
        },
      },
      patch: {
        tags: ['Contacts'],
        summary: 'Perbarui nama, nomor WhatsApp, atau email contact',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  phone: { type: 'string' },
                  email: { type: 'string', format: 'email', nullable: true },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Contact berhasil diperbarui' },
          '404': { description: 'Contact tidak ditemukan' },
          '409': { description: 'Nomor WhatsApp bentrok dengan contact lain' },
        },
      },
      delete: {
        tags: ['Contacts'],
        summary: 'Hapus contact',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Contact berhasil dihapus' },
          '404': { description: 'Contact tidak ditemukan' },
        },
      },
    },

    '/api/contact-groups': {
      get: {
        tags: ['Contact Groups'],
        summary: 'Daftar grup contact milik user',
        parameters: [
          {
            name: 'search',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Cari grup berdasarkan nama atau deskripsi',
          },
        ],
        responses: {
          '200': { description: 'Daftar grup contact beserta jumlah member' },
        },
      },
      post: {
        tags: ['Contact Groups'],
        summary: 'Buat grup contact baru',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: {
                  name: { type: 'string', example: 'Pelanggan VIP' },
                  description: { type: 'string', nullable: true, example: 'Daftar pelanggan prioritas' },
                  color: { type: 'string', example: '#25d366' },
                  contactIds: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Grup contact berhasil dibuat' },
          '409': { description: 'Nama grup sudah digunakan' },
        },
      },
    },

    '/api/contact-groups/{id}': {
      get: {
        tags: ['Contact Groups'],
        summary: 'Detail grup contact beserta daftar member-nya',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Detail grup contact' },
          '404': { description: 'Grup tidak ditemukan' },
        },
      },
      patch: {
        tags: ['Contact Groups'],
        summary: 'Perbarui nama, deskripsi, atau warna grup contact',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Grup contact berhasil diperbarui' },
          '404': { description: 'Grup tidak ditemukan' },
        },
      },
      delete: {
        tags: ['Contact Groups'],
        summary: 'Hapus grup contact dan lepaskan dari semua member',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Grup contact berhasil dihapus' },
          '404': { description: 'Grup tidak ditemukan' },
        },
      },
    },

    '/api/contact-groups/{id}/members': {
      post: {
        tags: ['Contact Groups'],
        summary: 'Tambahkan contact yang sudah ada sebagai member grup',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['contactIds'],
                properties: {
                  contactIds: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Contact berhasil ditambahkan ke grup' },
        },
      },
    },

    '/api/contact-groups/{id}/members/new-contact': {
      post: {
        tags: ['Contact Groups'],
        summary: 'Input contact baru dan otomatis di-tag ke grup ini',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'phone'],
                properties: {
                  name: { type: 'string', example: 'Andi Wijaya' },
                  phone: { type: 'string', example: '081234567899' },
                  email: { type: 'string', format: 'email', nullable: true },
                  tags: { type: 'array', items: { type: 'string' } },
                  attachIfExists: { type: 'boolean', example: true },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Contact baru berhasil dibuat dan ditambahkan ke grup' },
        },
      },
    },

    '/api/contact-groups/{id}/members/{contactId}': {
      delete: {
        tags: ['Contact Groups'],
        summary: 'Keluarkan satu member dari grup contact',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'contactId', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Member berhasil dikeluarkan dari grup' },
        },
      },
    },

    '/api/monitoring/overview': {
      get: {
        tags: ['Monitoring'],
        summary: 'Ringkasan monitoring seluruh sesi WhatsApp user, antrean pesan/webhook, dan API Key (khusus admin)',
        responses: {
          '200': { description: 'Data monitoring overview' },
          '403': { description: 'Hanya Super Admin / Admin' },
        },
      },
    },

    '/api/monitoring/sessions/{userId}/restart': {
      post: {
        tags: ['Monitoring'],
        summary: 'Restart socket WhatsApp milik user tertentu (khusus admin)',
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Sesi WhatsApp user sedang di-restart' },
          '403': { description: 'Hanya Super Admin / Admin' },
        },
      },
    },

    '/api/monitoring/sessions/{userId}/logout': {
      delete: {
        tags: ['Monitoring'],
        summary: 'Logout paksa sesi WhatsApp milik user tertentu (khusus admin)',
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Sesi WhatsApp user berhasil di-logout' },
          '403': { description: 'Hanya Super Admin / Admin' },
        },
      },
    },

    '/api/public/tarif': {
      get: {
        tags: ['Tarif Langganan'],
        summary: 'Katalog tarif langganan aktif (publik, tanpa login, rate-limited per IP)',
        security: [],
        parameters: [
          { name: 'unit', in: 'query', required: false, schema: { type: 'string', example: 'IDR' } },
          { name: 'billed', in: 'query', required: false, schema: { type: 'string', enum: ['monthly', 'yearly'] } },
        ],
        responses: {
          '200': { description: 'Daftar tarif aktif untuk katalog publik' },
          '429': { description: 'Rate limit terlampaui' },
          '503': { description: 'Firebase Realtime Database belum dikonfigurasi' },
        },
      },
    },

    '/api/tarif': {
      get: {
        tags: ['Tarif Langganan'],
        summary: 'Daftar tarif langganan (Super Admin & Admin melihat semua; role lain/API Key hanya melihat yang aktif)',
        parameters: [
          { name: 'unit', in: 'query', required: false, schema: { type: 'string', example: 'IDR' } },
          { name: 'billed', in: 'query', required: false, schema: { type: 'string', enum: ['monthly', 'yearly'] } },
          { name: 'is_active', in: 'query', required: false, schema: { type: 'boolean' }, description: 'Hanya berlaku untuk Super Admin dan Admin' },
          { name: 'search', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Daftar tarif langganan' },
          '401': { description: 'Unauthorized' },
        },
      },
      post: {
        tags: ['Tarif Langganan'],
        summary: 'Tambah tarif langganan baru (khusus Super Admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'price', 'billed'],
                properties: {
                  name: { type: 'string', example: 'Paket Pro' },
                  description: { type: 'string', nullable: true },
                  price: { type: 'number', example: 249000 },
                  original_price: { type: 'number', nullable: true, example: 299000 },
                  unit: { type: 'string', example: 'IDR' },
                  billed: { type: 'string', enum: ['monthly', 'yearly'], example: 'monthly' },
                  badge: { type: 'string', nullable: true, example: 'Populer' },
                  features: { type: 'array', items: { type: 'string' } },
                  limits: { $ref: '#/components/schemas/TarifLimits' },
                  trial_days: { type: 'integer', example: 14 },
                  sort_order: { type: 'integer', example: 1 },
                  is_active: { type: 'boolean', example: true },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Tarif berhasil ditambahkan' },
          '400': { description: 'Validasi payload gagal' },
          '403': { description: 'Hanya Super Admin yang dapat mengelola tarif' },
          '409': { description: 'Kombinasi nama, mata uang, dan periode sudah ada' },
        },
      },
    },

    '/api/tarif/{id}': {
      get: {
        tags: ['Tarif Langganan'],
        summary: 'Detail satu tarif langganan',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'trf_a1b2c3d4e5f67890' } }],
        responses: {
          '200': { description: 'Detail tarif' },
          '404': { description: 'Tarif tidak ditemukan' },
        },
      },
      patch: {
        tags: ['Tarif Langganan'],
        summary: 'Perbarui data atau status tarif langganan (khusus Super Admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'trf_a1b2c3d4e5f67890' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  description: { type: 'string', nullable: true },
                  price: { type: 'number' },
                  original_price: { type: 'number', nullable: true },
                  unit: { type: 'string' },
                  billed: { type: 'string', enum: ['monthly', 'yearly'] },
                  badge: { type: 'string', nullable: true },
                  features: { type: 'array', items: { type: 'string' } },
                  limits: { $ref: '#/components/schemas/TarifLimits' },
                  trial_days: { type: 'integer' },
                  sort_order: { type: 'integer' },
                  is_active: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Tarif berhasil diperbarui' },
          '400': { description: 'Validasi payload gagal' },
          '403': { description: 'Hanya Super Admin yang dapat mengelola tarif' },
          '404': { description: 'Tarif tidak ditemukan' },
          '409': { description: 'Kombinasi nama, mata uang, dan periode sudah ada' },
        },
      },
      delete: {
        tags: ['Tarif Langganan'],
        summary: 'Hapus tarif langganan (khusus Super Admin; ditolak 409 jika sudah dipakai langganan)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'trf_a1b2c3d4e5f67890' } }],
        responses: {
          '200': { description: 'Tarif berhasil dihapus' },
          '403': { description: 'Hanya Super Admin yang dapat mengelola tarif' },
          '404': { description: 'Tarif tidak ditemukan' },
          '409': { description: 'Tarif sudah digunakan oleh langganan' },
        },
      },
    },

    '/api/subscriptions': {
      get: {
        tags: ['Langganan'],
        summary: 'Daftar langganan milik user login (admin/super_admin dapat menggunakan ?scope=all)',
        parameters: [
          { name: 'scope', in: 'query', required: false, schema: { type: 'string', enum: ['mine', 'all'] } },
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['pending_payment', 'active', 'expired', 'cancelled', 'suspended'] } },
          { name: 'search', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Daftar langganan beserta ringkasan invoice terakhir' },
        },
      },
      post: {
        tags: ['Langganan'],
        summary: 'Buat langganan baru, terbitkan invoice awal, dan buat sesi pembayaran Midtrans Snap',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['nama_langganan', 'tarif_id', 'qty'],
                properties: {
                  nama_langganan: { type: 'string', example: 'WA Notifikasi Toko Utama' },
                  tarif_id: { type: 'string', example: 'trf_a1b2c3d4e5f67890' },
                  qty: { type: 'integer', minimum: 1, maximum: 36, example: 3 },
                  notify_phone: { type: 'string', nullable: true, example: '6281234567890' },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Langganan & invoice dibuat beserta snap_token Midtrans' },
          '400': { description: 'Payload tidak valid atau tarif non-IDR' },
          '403': { description: 'Role viewer bersifat read-only' },
        },
      },
    },

    '/api/subscriptions/quota': {
      get: {
        tags: ['Langganan'],
        summary: 'Ringkasan kuota paket aktif dan pemakaian bulan berjalan (pesan, sesi, API Key, akses broadcast)',
        responses: {
          '200': { description: 'Data kuota & pemakaian user' },
        },
      },
    },

    '/api/subscriptions/{id}': {
      get: {
        tags: ['Langganan'],
        summary: 'Detail langganan beserta seluruh riwayat invoice-nya',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: 'sub_a1b2c3d4e5f67890' } }],
        responses: {
          '200': { description: 'Detail langganan dan array invoices' },
          '404': { description: 'Langganan tidak ditemukan' },
        },
      },
      patch: {
        tags: ['Langganan'],
        summary: 'Ubah nama langganan atau nomor WA notifikasi',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  nama_langganan: { type: 'string' },
                  notify_phone: { type: 'string', nullable: true },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Langganan berhasil diperbarui' },
        },
      },
    },

    '/api/subscriptions/{id}/renew': {
      post: {
        tags: ['Langganan'],
        summary: 'Terbitkan invoice perpanjangan atau buat ulang invoice untuk langganan yang sama',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['qty'],
                properties: {
                  tarif_id: { type: 'string' },
                  qty: { type: 'integer', minimum: 1, maximum: 36, example: 1 },
                  replace_pending_invoice: { type: 'boolean', default: false },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'Invoice baru diterbitkan beserta snap_token' },
          '409': { description: 'Masih ada invoice aktif (unpaid/pending) pada langganan ini' },
        },
      },
    },

    '/api/subscriptions/{id}/cancel': {
      post: {
        tags: ['Langganan'],
        summary: 'Batalkan langganan yang masih berstatus pending_payment',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Langganan dibatalkan' },
          '400': { description: 'Hanya langganan pending_payment yang bisa dibatalkan' },
        },
      },
    },

    '/api/invoices': {
      get: {
        tags: ['Langganan'],
        summary: 'Daftar invoice milik user login',
        parameters: [
          { name: 'subscription_id', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'status', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'Daftar invoice' },
        },
      },
    },

    '/api/invoices/{id}/pay': {
      post: {
        tags: ['Langganan'],
        summary: 'Ambil snap_token untuk melanjutkan pembayaran invoice yang belum lunas',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Data pembayaran Midtrans Snap' },
          '400': { description: 'Invoice sudah lunas atau kadaluarsa' },
        },
      },
    },

    '/api/invoices/{id}/sync': {
      post: {
        tags: ['Langganan'],
        summary: 'Sinkronkan status pembayaran invoice langsung dari Midtrans Core API (cooldown 10 detik)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'Hasil sinkronisasi status invoice & aktivasi otomatis bila lunas' },
          '429': { description: 'Cooldown 10 detik belum selesai' },
        },
      },
    },

    '/api/webhooks/midtrans': {
      post: {
        tags: ['Langganan'],
        summary: 'Webhook HTTP Notification dari Midtrans (verifikasi SHA-512 signature & aktivasi otomatis idempoten)',
        security: [],
        responses: {
          '200': { description: 'Webhook diproses' },
          '403': { description: 'Signature key tidak valid' },
        },
      },
    },

    '/api/vouchers/available': {
      get: {
        tags: ['Voucher'],
        summary: 'Daftar voucher publik aktif yang tersedia untuk checkout user',
        parameters: [
          { name: 'tarif_id', in: 'query', schema: { type: 'string' } },
          { name: 'qty', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 36 } },
          { name: 'invoice_type', in: 'query', schema: { type: 'string', enum: ['initial', 'renewal'] } },
        ],
        responses: { '200': { description: 'Daftar voucher publik beserta estimasi potongan' } },
      },
    },

    '/api/vouchers/validate': {
      post: {
        tags: ['Voucher'],
        summary: 'Validasi kode voucher & simulasi potongan sebelum checkout (dilengkapi rate-limit)',
        responses: {
          '200': { description: 'Voucher valid beserta rincian subtotal, discount_amount, total_amount' },
          '400': { description: 'Syarat voucher tidak terpenuhi' },
          '404': { description: 'Kode voucher tidak ditemukan' },
          '409': { description: 'Kuota voucher habis atau batas per akun tercapai' },
          '429': { description: 'Terlalu banyak percobaan validasi' },
        },
      },
    },

    '/api/vouchers/generate-code': {
      get: {
        tags: ['Voucher'],
        summary: 'Generate kode voucher acak (khusus Super Admin)',
        parameters: [{ name: 'prefix', in: 'query', schema: { type: 'string' } }],
        responses: { '200': { description: 'Kode voucher acak' } },
      },
    },

    '/api/vouchers': {
      get: {
        tags: ['Voucher'],
        summary: 'Daftar seluruh voucher & ringkasan KPI (khusus Super Admin)',
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'inactive', 'scheduled', 'expired', 'exhausted'] } },
          { name: 'discount_type', in: 'query', schema: { type: 'string', enum: ['fixed', 'percentage'] } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Daftar voucher & KPI' } },
      },
      post: {
        tags: ['Voucher'],
        summary: 'Buat voucher baru nominal atau persentase (khusus Super Admin)',
        responses: {
          '201': { description: 'Voucher berhasil dibuat' },
          '409': { description: 'Kode voucher sudah digunakan' },
        },
      },
    },

    '/api/vouchers/{id}': {
      get: {
        tags: ['Voucher'],
        summary: 'Detail 1 voucher (khusus Super Admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Detail voucher' }, '404': { description: 'Tidak ditemukan' } },
      },
      patch: {
        tags: ['Voucher'],
        summary: 'Perbarui voucher (kode & skema diskon dikunci jika sudah pernah dipakai; khusus Super Admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Voucher diperbarui' }, '409': { description: 'Field terkunci karena sudah dipakai' } },
      },
      delete: {
        tags: ['Voucher'],
        summary: 'Hapus voucher yang belum pernah dipakai (khusus Super Admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Voucher dihapus' }, '409': { description: 'Sudah pernah dipakai, nonaktifkan saja' } },
      },
    },

    '/api/vouchers/{id}/usages': {
      get: {
        tags: ['Voucher'],
        summary: 'Daftar riwayat penggunaan voucher (reserved/redeemed/released; khusus Super Admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Daftar penggunaan voucher' } },
      },
    },
  },
};

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

function resolveOperationAccessLevel(pathKey: string, method: string): ApiAccessLevel {
  const m = method.toLowerCase();

  // 1. Khusus Super Admin
  if (
    pathKey === '/api/auth/config' ||
    pathKey.startsWith('/api/subscriptions/admin') ||
    pathKey === '/api/webhooks/midtrans' ||
    (pathKey.startsWith('/api/tarif') && m !== 'get') ||
    (pathKey.startsWith('/api/vouchers') &&
      pathKey !== '/api/vouchers/available' &&
      pathKey !== '/api/vouchers/validate')
  ) {
    return 'super_admin';
  }

  // 2. Khusus Super Admin & Admin
  if (
    pathKey.startsWith('/api/users') ||
    pathKey.startsWith('/api/monitoring') ||
    pathKey === '/api/reports/sync'
  ) {
    return 'admin';
  }

  // 3. Membutuhkan izin tulis (bukan viewer)
  if (
    pathKey === '/api/session/qr' ||
    pathKey === '/api/vouchers/validate' ||
    (m !== 'get' &&
      !pathKey.startsWith('/api/auth/login') &&
      !pathKey.startsWith('/api/auth/google') &&
      !pathKey.startsWith('/api/auth/logout'))
  ) {
    return 'write';
  }

  return 'all';
}

function isAccessAllowedForRole(level: ApiAccessLevel, role?: SessionRole | null): boolean {
  if (role === 'super_admin') return true;
  if (role === 'admin') return level !== 'super_admin';
  if (role === 'operator') return level === 'all' || level === 'write';
  // viewer atau fallback aman
  return level === 'all';
}

function formatSummaryWithRoleBadge(summary: string | undefined, level: ApiAccessLevel): string {
  const base = (summary || '').trim();
  if (level === 'super_admin') {
    return base.startsWith('[Super Admin]') ? base : `[Super Admin] ${base}`;
  }
  if (level === 'admin') {
    return base.startsWith('[Admin]') ? base : `[Admin] ${base}`;
  }
  if (level === 'write') {
    return base.startsWith('[Write]') ? base : `[Write] ${base}`;
  }
  return base;
}

const ROLE_DISPLAY_LABEL: Record<SessionRole, string> = {
  super_admin: 'Super Admin (semua endpoint termasuk administrasi sistem)',
  admin: 'Admin (endpoint operasional, users, & monitoring; endpoint khusus Super Admin disembunyikan)',
  operator: 'Operator (endpoint operasional milik sendiri; endpoint Admin & Super Admin disembunyikan)',
  viewer: 'Viewer (read-only; hanya endpoint baca yang dapat diakses)',
};

/**
 * Menghasilkan salinan OpenAPI spec yang sudah difilter & diberi label role
 * sesuai level akses user yang sedang login (atau pemilik API Key).
 */
export function getSwaggerSpecForRole(role?: SessionRole | null): Record<string, unknown> {
  const effectiveRole: SessionRole = role || 'viewer';
  const rawPaths = swaggerSpec.paths as Record<string, Record<string, Record<string, unknown>>>;
  const filteredPaths: Record<string, Record<string, unknown>> = {};
  const usedTags = new Set<string>();

  for (const [pathKey, pathItem] of Object.entries(rawPaths)) {
    const nextPathItem: Record<string, unknown> = {};
    let hasAllowedMethod = false;

    for (const [key, value] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(key.toLowerCase())) {
        nextPathItem[key] = value;
        continue;
      }

      const level = resolveOperationAccessLevel(pathKey, key);
      if (!isAccessAllowedForRole(level, effectiveRole)) {
        continue;
      }

      const op = { ...value };
      op.summary = formatSummaryWithRoleBadge(
        typeof op.summary === 'string' ? op.summary : '',
        level
      );
      op['x-access-role'] = level;

      if (Array.isArray(op.tags)) {
        for (const t of op.tags) {
          if (typeof t === 'string') usedTags.add(t);
        }
      }

      nextPathItem[key] = op;
      hasAllowedMethod = true;
    }

    if (hasAllowedMethod) {
      filteredPaths[pathKey] = nextPathItem;
    }
  }

  const filteredTags = swaggerSpec.tags.filter((t) => usedTags.has(t.name));

  return {
    ...swaggerSpec,
    info: {
      ...swaggerSpec.info,
      description:
        `${swaggerSpec.info.description}\n\n` +
        `**Level Akses Aktif:** ${ROLE_DISPLAY_LABEL[effectiveRole]}\n` +
        `*(Badge endpoint: \`[Super Admin]\` = khusus Super Admin, \`[Admin]\` = Super Admin & Admin, \`[Write]\` = selain Viewer)*`,
    },
    tags: filteredTags,
    paths: filteredPaths,
  };
}
