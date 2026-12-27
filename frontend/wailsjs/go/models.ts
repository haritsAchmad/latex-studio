export namespace main {

	export class Document {
	    path: string;
	    source: string;
	    buffers: project.Buffer[];

	    static createFrom(source: any = {}) {
	        return new Document(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.source = source["source"];
	        this.buffers = this.convertValues(source["buffers"], project.Buffer);
	    }

		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class OpenResult {
	    path: string;
	    main: string;
	    content: string;
	    cancelled: boolean;

	    static createFrom(source: any = {}) {
	        return new OpenResult(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.main = source["main"];
	        this.content = source["content"];
	        this.cancelled = source["cancelled"];
	    }
	}
	export class SaveResult {
	    path: string;
	    cancelled: boolean;

	    static createFrom(source: any = {}) {
	        return new SaveResult(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.cancelled = source["cancelled"];
	    }
	}

}

export namespace project {

	export class Buffer {
	    path: string;
	    content: string;

	    static createFrom(source: any = {}) {
	        return new Buffer(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.content = source["content"];
	    }
	}
	export class File {
	    name: string;
	    path: string;
	    editable: boolean;
	    exists: boolean;
	    outside: boolean;

	    static createFrom(source: any = {}) {
	        return new File(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.path = source["path"];
	        this.editable = source["editable"];
	        this.exists = source["exists"];
	        this.outside = source["outside"];
	    }
	}

}

export namespace tectonic {

	export class Result {
	    pdf: number[];
	    log: string;
	    ok: boolean;

	    static createFrom(source: any = {}) {
	        return new Result(source);
	    }

	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.pdf = source["pdf"];
	        this.log = source["log"];
	        this.ok = source["ok"];
	    }
	}

}
