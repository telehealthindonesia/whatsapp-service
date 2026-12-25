export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'TSI WhatsApp Gateway Service API',
    version: '1.0.0',
    description:
      'REST API documentation untuk TSI WhatsApp Gateway Service (Baileys + BullMQ + Firebase Realtime Database).\n\n' +
      '**Autentikasi:**\n' +
      '- Semua endpoint `/api/*` (kecuali `/api/health` dan `/api/auth/login`) memerlukan **API Key** (`x-api-key` header, `Authorization: Bearer <API_KEY>`, atau query `?apiKey=<API_KEY>`) **atau** sesi login dashboard yang aktif.\n' +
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
    { name: 'API Keys', description: 'Manajemen API Key dinamis (buat, edit, rotasi, status, masa berlaku, callback webhook)' },
    { name: 'Dashboard Auth', description: 'Autentikasi dan manajemen akun dashboard' },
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
          name: { type: 'string', example: 'Backend ERP' },
          callback_url: { type: 'string', nullable: true, example: 'https://erp.example.com/webhook/whatsapp' },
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

    '/api/session/status': {
      get: {
        tags: ['Session'],
        summary: 'Cek status koneksi WhatsApp',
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
        summary: 'Daftar semua API Key (memerlukan sesi login dashboard)',
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['active', 'suspend', 'revoke', 'pending'] },
            description: 'Filter berdasarkan status API Key',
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
  },
};
