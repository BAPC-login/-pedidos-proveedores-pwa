// One taxonomy for desktop, mobile and command palette. Permission enforcement remains server-side.
export function navigationGroups({role='',purchaseContexts=false}={}){
 const admin=['owner','admin'].includes(role),finance=['owner','admin','finance','approver'].includes(role),catalog=['owner','admin','purchaser'].includes(role);
 return [
  {label:'Operación',items:[{view:'dashboard',label:'Inicio',icon:'settings'},{view:'orders',label:'Pedidos vigentes',icon:'orders'},{view:'receiving',label:'Recepción',icon:'receiving'},{view:'history',label:'Historial',icon:'history'},...(purchaseContexts?[{view:'events',label:'Eventos y presupuestos',icon:'orders'}]:[])]},
  {label:'Documentos y finanzas',items:[{view:'invoices',label:'Documentos',icon:'documents'},...(finance?[{view:'finance',label:'Facturas y pagos',icon:'finance'}]:[]),...(['owner','admin','approver'].includes(role)?[{view:'approvals',label:'Aprobaciones',icon:'receiving'}]:[])]},
  {label:'Catálogo',items:[{view:'catalog',label:'Productos',icon:'products'},{view:'suppliers',label:'Proveedores',icon:'suppliers'},...(catalog?[{view:'operations',subview:'products',label:'Categorías y recorrido',icon:'settings'}]:[])]},
  {label:'Administración',items:[{view:'settings',label:'Configuración',icon:'settings'},...(admin?[{view:'team',label:'Usuarios',icon:'users'},{view:'audit',label:'Auditoría',icon:'audit'}]:[])]}
 ];
}
