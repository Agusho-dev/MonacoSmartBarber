// =============================================================
// Permission constants and helpers for the role management system
// =============================================================

export interface PermissionCategory {
    label: string
    permissions: Record<string, string>
}

/**
 * All available permission categories and their individual permissions.
 * Key format: "category.permission" (e.g. "dashboard.access")
 */
export const PERMISSION_CATEGORIES: Record<string, PermissionCategory> = {
    dashboard: {
        label: 'Panel de Administración',
        permissions: {
            'dashboard.access': 'Acceso al sistema (Obligatorio para entrar)',
            'dashboard.home': 'Ver inicio (Métricas generales)',
        },
    },
    queue: {
        label: 'Fila',
        permissions: {
            'queue.view': 'Ver fila',
            'queue.manage': 'Gestionar fila (iniciar, completar)',
            'queue.reassign': 'Reasignar clientes entre barberos',
            'queue.hide_self': 'Ocultarse del check-in de clientes',
        },
    },
    monitoreo: {
        label: 'Monitoreo',
        permissions: {
            'monitoreo.view': 'Ver las cámaras en vivo de sus sucursales',
            'monitoreo.control': 'Girar las cámaras y escuchar (donde esté habilitado)',
            'monitoreo.manage': 'Conectar y configurar las cámaras y la tablet de cada local',
        },
    },
    staff: {
        label: 'Equipo',
        permissions: {
            'staff.view': 'Ver equipo',
            'staff.create': 'Crear miembros del staff',
            'staff.edit': 'Editar miembros del staff',
            'staff.deactivate': 'Activar/Desactivar miembros',
            'staff.hide': 'Ocultar/Mostrar miembros en check-in',
        },
    },
    rrhh: {
        label: 'Recursos humanos',
        permissions: {
            'rrhh.view': 'Ver candidatos a barbero',
            'rrhh.manage': 'Gestionar candidatos y mandarles mensajes',
        },
    },
    breaks: {
        label: 'Descansos',
        permissions: {
            'breaks.view': 'Ver descansos',
            'breaks.grant': 'Otorgar descansos',
            'breaks.configure': 'Configurar tipos de descanso',
        },
    },
    finances: {
        label: 'Finanzas',
        permissions: {
            'finances.view_summary': 'Ver resumen financiero',
            'finances.view_expenses': 'Ver egresos (gastos variables)',
            'finances.view_fixed': 'Ver gastos fijos',
            'finances.manage_fixed': 'Gestionar gastos fijos y pagos mensuales',
            'finances.view_accounts': 'Ver cuentas de cobro',
            'finances.create_expense': 'Crear gastos',
            'finances.manage_accounts': 'Gestionar cuentas de pago',
        },
    },
    caja: {
        label: 'Caja',
        permissions: {
            'caja.view': 'Ver caja diaria (tickets, totales por método, cierres)',
            'caja.export': 'Exportar reportes de caja (CSV/ZIP)',
            'caja.cierre': 'Cerrar la caja de efectivo con arqueo',
        },
    },
    historial: {
        label: 'Historial',
        permissions: {
            'historial.view': 'Ver el historial de acciones del equipo',
        },
    },
    comprobantes: {
        label: 'Comprobantes',
        permissions: {
            'comprobantes.view': 'Ver la conciliación de comprobantes de transferencia',
            'comprobantes.manage': 'Conciliar a mano y configurar el escaneo de comprobantes',
        },
    },
    conciliacion: {
        label: 'Conciliación Mercado Pago',
        permissions: {
            'conciliacion.view': 'Ver si las transferencias reales de Mercado Pago cuadran con lo cobrado',
            'conciliacion.manage': 'Conectar cuentas de Mercado Pago, sincronizar y resolver diferencias',
        },
    },
    arca: {
        label: 'Facturación ARCA',
        permissions: {
            'arca.view': 'Ver el facturador y los comprobantes emitidos',
            'arca.emit': 'Emitir facturas y notas de crédito ante ARCA',
            'arca.manage': 'Configurar el facturador y el cupo de facturación',
        },
    },
    senas: {
        label: 'Señas',
        permissions: {
            'senas.view': 'Ver las señas cobradas y el estado de los cobros online',
            'senas.manage': 'Configurar la seña por sucursal y conectar Mercado Pago',
            'senas.refund': 'Devolver una seña por Mercado Pago',
        },
    },
    salary: {
        label: 'Sueldos',
        permissions: {
            'salary.view': 'Ver sueldos',
            'salary.view_commissions': 'Ver comisiones',
            'salary.configure': 'Configurar esquemas de sueldo',
            'salary.pay': 'Registrar pagos de sueldo',
        },
    },
    clients: {
        label: 'Clientes',
        permissions: {
            'clients.view': 'Ver clientes',
            'clients.edit': 'Editar clientes',
        },
    },
    services: {
        label: 'Servicios y Productos',
        permissions: {
            'services.view': 'Ver servicios y productos',
            'services.manage': 'Crear/editar/eliminar servicios',
            'products.manage': 'Crear/editar/eliminar productos',
            'products.sell': 'Registrar ventas de productos',
        },
    },
    history: {
        label: 'Historial de servicios',
        permissions: {
            'history.delete': 'Borrar visitas cobradas del historial',
        },
    },
    stats: {
        label: 'Estadísticas',
        permissions: {
            'stats.view': 'Ver estadísticas',
        },
    },
    incentives: {
        label: 'Incentivos',
        permissions: {
            'incentives.view': 'Ver incentivos',
            'incentives.manage': 'Gestionar reglas de incentivos',
            'incentives.achieve': 'Registrar logros',
        },
    },
    discipline: {
        label: 'Disciplina',
        permissions: {
            'discipline.view': 'Ver disciplina',
            'discipline.manage': 'Gestionar reglas disciplinarias',
            'discipline.record': 'Registrar eventos disciplinarios',
        },
    },
    calendar: {
        label: 'Calendario',
        permissions: {
            'calendar.view': 'Ver calendario y horarios',
            'calendar.manage': 'Gestionar horarios y excepciones',
        },
    },
    appointments: {
        label: 'Turnos',
        permissions: {
            'appointments.view': 'Ver agenda de turnos y link público',
            'appointments.manage': 'Crear, confirmar, cancelar y marcar no-show',
            'appointments.configure': 'Configurar el sistema de turnos y personalización',
        },
    },
    branches: {
        label: 'Sucursales',
        permissions: {
            'branches.view': 'Ver sucursales',
            'branches.manage': 'Crear/editar sucursales',
        },
    },
    rewards: {
        label: 'Fidelización',
        permissions: {
            'rewards.view': 'Ver programa de fidelización',
            'rewards.manage': 'Gestionar recompensas y catálogo',
        },
    },
    notifications: {
        label: 'Notificaciones push',
        permissions: {
            'notifications.view': 'Ver campañas, automatizaciones y dispositivos de la app',
            'notifications.manage': 'Crear y enviar campañas push y configurar las notificaciones automáticas',
        },
    },
    agreements: {
        label: 'Convenios Comerciales',
        permissions: {
            'agreements.view': 'Ver convenios y partners',
            'agreements.manage': 'Invitar partners, aprobar/rechazar convenios',
        },
    },
    settings: {
        label: 'Configuración',
        permissions: {
            'settings.view': 'Ver configuración',
            'settings.manage': 'Modificar configuración general',
        },
    },
    roles: {
        label: 'Roles',
        permissions: {
            'roles.manage': 'Gestionar roles y permisos',
        },
    },
}

/**
 * Descripciones breves de cada permiso para mostrar al usuario en el editor de roles.
 */
export const PERMISSION_DESCRIPTIONS: Record<string, string> = {
    'dashboard.access': 'Sin este permiso el usuario no puede ingresar al panel. Es obligatorio para cualquier rol.',
    'dashboard.home': 'Muestra las métricas del día: atenciones, ingresos y resumen general.',

    'queue.view': 'Permite ver la fila de espera de clientes en tiempo real.',
    'queue.manage': 'Permite iniciar atenciones, marcarlas como completadas y gestionar el flujo de la fila.',
    'queue.reassign': 'Permite mover un cliente de un barbero a otro dentro de la fila activa.',
    'queue.hide_self': 'El barbero puede ocultarse del listado de selección en el kiosco de check-in.',

    'monitoreo.view': 'Permite ver en vivo las cámaras de las sucursales que tiene asignadas, junto con lo que pasa en la fila. Son imágenes de clientes y del equipo: dalo con cuidado.',
    'monitoreo.control': 'Permite girar las cámaras, ir a posiciones guardadas y escuchar el sonido de las que lo tengan habilitado.',
    'monitoreo.manage': 'Permite vincular la tablet (o la compu) que conecta cada local, agregar, editar y quitar cámaras, y habilitar el sonido.',

    'staff.view': 'Permite ver el listado del equipo, sus datos y estadísticas básicas.',
    'staff.create': 'Permite agregar nuevos barberos u otros miembros al equipo.',
    'staff.edit': 'Permite modificar nombre, sucursal, PIN y datos de miembros existentes.',
    'staff.deactivate': 'Permite activar o dar de baja miembros sin eliminarlos permanentemente.',
    'staff.hide': 'Permite ocultar o mostrar un miembro en el flujo de selección del check-in.',

    'rrhh.view': 'Permite ver los candidatos a barbero que escribieron por WhatsApp o Instagram, su historial y el material que mandaron.',
    'rrhh.manage': 'Permite cambiar el estado de un candidato, cargarle datos y mandarle mensajes o difusiones. Son mensajes reales a personas reales.',

    'breaks.view': 'Permite ver el historial y estado actual de los descansos del equipo.',
    'breaks.grant': 'Permite autorizar y otorgar descansos a los miembros del equipo.',
    'breaks.configure': 'Permite crear y editar los tipos de descanso disponibles y su duración.',

    'finances.view_summary': 'Permite ver el resumen de ingresos y egresos del negocio.',
    'finances.view_expenses': 'Permite ver el detalle de gastos variables registrados.',
    'finances.view_fixed': 'Permite ver los gastos fijos configurados para el negocio.',
    'finances.manage_fixed': 'Permite crear/editar el catálogo de gastos fijos, generar los pagos del mes y marcarlos como pagados.',
    'finances.view_accounts': 'Permite ver las cuentas de cobro (efectivo, transferencia, etc.).',
    'finances.create_expense': 'Permite registrar nuevos gastos e ingresos en el sistema.',
    'finances.manage_accounts': 'Permite crear, editar y eliminar cuentas y métodos de pago.',

    'caja.view': 'Permite ver la caja del día: tickets cobrados, totales por método de pago y cierres de barberos.',
    'caja.export': 'Permite exportar los reportes de caja a CSV o ZIP (por barbero o por período).',
    'caja.cierre': 'Permite hacer el cierre de la caja de efectivo de sus sucursales: ve cuánto debería haber en el cajón (cambio, cobros y propinas en efectivo, gastos pagados en efectivo), cuenta los billetes y deja registrado el arqueo, la diferencia y lo que se retira. Sólo el efectivo: no da acceso al resto de la Caja (transferencias, tarjetas, cuentas).',

    'historial.view': 'Permite ver quién hizo qué en la fila, los descansos y la caja: clientes agregados, movidos o sacados de la fila, cortes iniciados o cobrados desde el dashboard, descansos dados, aprobados o cancelados, cierres de caja y cambios en el equipo (altas, roles, accesos y bajas). El registro no se puede editar ni borrar.',

    'comprobantes.view': 'Permite ver el tablero de conciliación: cruza cada cobro por transferencia contra su comprobante escaneado.',
    'comprobantes.manage': 'Permite conciliar comprobantes a mano, marcar problemas y elegir el motor de lectura (IA/OCR).',
    'conciliacion.view': 'Permite ver la conciliación con Mercado Pago: lo que entró de verdad en cada cuenta contra lo cobrado por transferencia, con el nombre de quien pagó. Incluye las diferencias y su evidencia.',
    'conciliacion.manage': 'Permite conectar las cuentas de Mercado Pago (link para el titular o access token), sincronizarlas, vincular movimientos a mano y marcar diferencias como revisadas.',
    'arca.view': 'Permite ver el facturador: el cupo del período, las ventas facturables y los comprobantes ya emitidos con su CAE.',
    'arca.emit': 'Permite emitir facturas electrónicas y notas de crédito ante ARCA. Son comprobantes fiscales reales: una vez emitidos sólo se anulan con nota de crédito.',
    'arca.manage': 'Permite configurar el facturador (CUIT, certificado, punto de venta) y definir el cupo: cuánto de lo que se vende se factura.',
    'senas.view': 'Permite ver las señas cobradas por Mercado Pago, en qué estado está cada una y si la cuenta de cada sucursal está conectada.',
    'senas.manage': 'Permite prender la seña por sucursal, definir el porcentaje y la política de cancelación, y conectar la cuenta de Mercado Pago.',
    'senas.refund': 'Permite devolver una seña por Mercado Pago. Es plata que sale de la cuenta de la sucursal: va separado de configurar la seña. Una devolución es irreversible.',

    'salary.view': 'Permite ver los sueldos configurados para cada miembro del equipo.',
    'salary.view_commissions': 'Permite ver el detalle de comisiones generadas por atención.',
    'salary.configure': 'Permite definir el esquema de sueldo: fijo, comisión por corte o combinado.',
    'salary.pay': 'Permite registrar el pago de sueldos y marcarlos como liquidados.',

    'clients.view': 'Permite ver el listado de clientes y su historial de visitas.',
    'clients.edit': 'Permite modificar los datos de perfil de los clientes.',

    'services.view': 'Permite ver el catálogo de servicios y productos del negocio.',
    'services.manage': 'Permite crear, editar y eliminar servicios del catálogo.',
    'products.manage': 'Permite crear, editar y eliminar productos del inventario.',
    'products.sell': 'Permite registrar ventas de productos desde el panel.',

    'history.delete': 'Permite borrar una visita ya cobrada desde el historial de Servicios y Productos. La plata, la comisión y la visita desaparecen de Caja, Estadísticas y Finanzas: es sólo para corregir una carga equivocada. Las visitas con productos vendidos no se pueden borrar. Dueños y administradores lo tienen siempre.',

    'stats.view': 'Permite acceder a los reportes y estadísticas históricas del negocio.',

    'incentives.view': 'Permite ver las reglas y logros del programa de incentivos.',
    'incentives.manage': 'Permite crear y modificar las reglas del programa de incentivos.',
    'incentives.achieve': 'Permite registrar manualmente un logro de incentivo para un barbero.',

    'discipline.view': 'Permite ver el registro de eventos y reglas disciplinarias del equipo.',
    'discipline.manage': 'Permite crear y modificar las reglas del sistema disciplinario.',
    'discipline.record': 'Permite cargar un evento disciplinario a un miembro del equipo.',

    'calendar.view': 'Permite ver los horarios semanales y excepciones de los barberos.',
    'calendar.manage': 'Permite editar horarios, agregar bloques y registrar ausencias o días especiales.',

    'appointments.view': 'Permite ver la agenda de turnos reservados y acceder al link público del turnero.',
    'appointments.manage': 'Permite crear turnos manualmente, confirmarlos, cancelarlos y marcar no-shows.',
    'appointments.configure': 'Permite configurar el sistema de turnos: horarios, buffer, servicios, staff y personalización.',

    'branches.view': 'Permite ver el listado de sucursales y sus datos básicos.',
    'branches.manage': 'Permite crear nuevas sucursales y modificar la configuración de las existentes.',

    'rewards.view': 'Permite ver el programa de fidelización y el catálogo de recompensas.',
    'rewards.manage': 'Permite crear y editar recompensas, niveles y reglas del programa de fidelización.',

    'notifications.view': 'Permite ver las campañas push enviadas a la app de clientes, las notificaciones automáticas y cuántos dispositivos tienen la app instalada.',
    'notifications.manage': 'Permite crear, programar y cancelar campañas push, enviarse pruebas y editar los textos y horarios de las notificaciones automáticas (recordatorios, cancelaciones, premios).',

    'agreements.view': 'Permite ver el listado de partners aliados y los beneficios que ofrecen a los clientes.',
    'agreements.manage': 'Permite invitar nuevos partners, aprobar o rechazar beneficios y pausar convenios.',

    'settings.view': 'Permite ver la configuración general del negocio.',
    'settings.manage': 'Permite modificar la configuración del sistema, datos del negocio y preferencias.',

    'roles.manage': 'Permite crear, editar y eliminar roles, y asignar permisos a cada uno. Solo para dueños.',
}

/**
 * Flat list of all permission keys for validation
 */
export const ALL_PERMISSION_KEYS: string[] = Object.values(PERMISSION_CATEGORIES).flatMap(
    (cat) => Object.keys(cat.permissions)
)

/**
 * Check if a permissions object has a specific permission enabled.
 */
export function hasPermission(
    permissions: Record<string, boolean> | null | undefined,
    key: string
): boolean {
    if (!permissions) return false
    return permissions[key] === true
}

/**
 * Get effective permissions for a staff member.
 * Owner always gets all permissions.
 */
export function getEffectivePermissions(
    rolePermissions: Record<string, boolean> | null | undefined,
    isOwner: boolean
): Record<string, boolean> {
    if (isOwner) {
        const allPerms: Record<string, boolean> = {}
        ALL_PERMISSION_KEYS.forEach((key) => {
            allPerms[key] = true
        })
        return allPerms
    }
    return rolePermissions ?? {}
}

/**
 * Count how many permissions are enabled in a permissions object.
 */
export function countActivePermissions(permissions: Record<string, boolean> | null | undefined): number {
    if (!permissions) return 0
    return Object.values(permissions).filter(Boolean).length
}
